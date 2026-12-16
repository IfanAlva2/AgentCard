//! # Approval Queue Policy Contract (AgentCard stage 3)
//!
//! Human approval queue above a per-payment threshold, enforced on-chain:
//!
//! - A `transfer` at or below `threshold` executes directly (agent alone).
//! - A `transfer` above `threshold` is rejected by `enforce` unless an
//!   APPROVED queue request exists matching (smart_account, rule, to,
//!   amount). The matching request is consumed (marked EXECUTED) by
//!   `enforce`, so one approval authorizes exactly one payment.
//! - The agent creates a queue request with `request_payment` (PENDING).
//! - Only the configured owner address can `approve` or `reject` a pending
//!   request (`owner.require_auth()`). A rejected request can never be
//!   consumed, so the payment can never execute through this rule.
//!
//! Enforcement boundary: everything above is on-chain. The only off-chain
//! part is how the owner learns about pending requests (dashboard/indexer
//! reading `get_request` / events).
use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, Address,
    Env, TryFromVal, Vec,
};
use stellar_accounts::{
    policies::Policy,
    smart_account::{ContextRule, ContextRuleType, Signer},
};

/// Installation parameters: payments strictly above `threshold` need an
/// approved queue request; `owner` is the only address that may approve or
/// reject requests.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct ApprovalAccountParams {
    pub threshold: i128,
    pub owner: Address,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct ApprovalConfig {
    pub threshold: i128,
    pub owner: Address,
}

/// Queue request status codes.
pub const STATUS_PENDING: u32 = 0;
pub const STATUS_APPROVED: u32 = 1;
pub const STATUS_REJECTED: u32 = 2;
pub const STATUS_EXECUTED: u32 = 3;

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct PaymentRequest {
    pub smart_account: Address,
    pub context_rule_id: u32,
    pub to: Address,
    pub amount: i128,
    pub status: u32,
    pub created_ledger: u32,
}

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq)]
#[repr(u32)]
pub enum ApprovalError {
    NotInstalled = 3300,
    AlreadyInstalled = 3301,
    InvalidThreshold = 3302,
    OnlyCallContractAllowed = 3303,
    /// Over-threshold payment without a matching approved request.
    ApprovalRequired = 3304,
    NotAllowed = 3305,
    RequestNotFound = 3306,
    RequestNotPending = 3307,
    /// Queue requests are only for over-threshold payments.
    BelowThreshold = 3308,
}

#[contracttype]
pub enum ApprovalStorageKey {
    Config(Address, u32),
    Request(u64),
    NextId,
}

const DAY_IN_LEDGERS: u32 = 17280;
const TTL_EXTEND: u32 = 30 * DAY_IN_LEDGERS;
const TTL_THRESHOLD: u32 = TTL_EXTEND - DAY_IN_LEDGERS;

fn config_key(smart_account: &Address, rule_id: u32) -> ApprovalStorageKey {
    ApprovalStorageKey::Config(smart_account.clone(), rule_id)
}

fn get_config(e: &Env, smart_account: &Address, rule_id: u32) -> ApprovalConfig {
    let key = config_key(smart_account, rule_id);
    e.storage()
        .persistent()
        .get(&key)
        .inspect(|_| e.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND))
        .unwrap_or_else(|| panic_with_error!(e, ApprovalError::NotInstalled))
}

#[contract]
pub struct ApprovalPolicyContract;

#[contractimpl]
impl Policy for ApprovalPolicyContract {
    type AccountParams = ApprovalAccountParams;

    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        if authenticated_signers.is_empty() {
            panic_with_error!(e, ApprovalError::NotAllowed)
        }
        let config = get_config(e, &smart_account, context_rule.id);

        let (to, amount) = match &context {
            Context::Contract(ContractContext { fn_name, args, .. })
                if fn_name == &symbol_short!("transfer") =>
            {
                let to = args
                    .get(1)
                    .and_then(|v| Address::try_from_val(e, &v).ok())
                    .unwrap_or_else(|| panic_with_error!(e, ApprovalError::NotAllowed));
                let amount = args
                    .get(2)
                    .and_then(|v| i128::try_from_val(e, &v).ok())
                    .unwrap_or_else(|| panic_with_error!(e, ApprovalError::NotAllowed));
                (to, amount)
            }
            _ => panic_with_error!(e, ApprovalError::NotAllowed),
        };

        if amount < 0 {
            panic_with_error!(e, ApprovalError::NotAllowed)
        }
        if amount <= config.threshold {
            return; // under threshold: agent pays directly
        }

        // Over threshold: require and consume a matching APPROVED request.
        let next_id: u64 = e
            .storage()
            .instance()
            .get(&ApprovalStorageKey::NextId)
            .unwrap_or(1);
        let mut id = 1u64;
        while id < next_id {
            let key = ApprovalStorageKey::Request(id);
            if let Some(mut req) = e.storage().persistent().get::<_, PaymentRequest>(&key) {
                if req.status == STATUS_APPROVED
                    && req.smart_account == smart_account
                    && req.context_rule_id == context_rule.id
                    && req.to == to
                    && req.amount == amount
                {
                    req.status = STATUS_EXECUTED;
                    e.storage().persistent().set(&key, &req);
                    e.storage()
                        .persistent()
                        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
                    return;
                }
            }
            id += 1;
        }
        panic_with_error!(e, ApprovalError::ApprovalRequired)
    }

    fn install(
        e: &Env,
        install_params: Self::AccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        if !matches!(context_rule.context_type, ContextRuleType::CallContract(_)) {
            panic_with_error!(e, ApprovalError::OnlyCallContractAllowed)
        }
        if install_params.threshold < 0 {
            panic_with_error!(e, ApprovalError::InvalidThreshold)
        }
        let key = config_key(&smart_account, context_rule.id);
        if e.storage().persistent().has(&key) {
            panic_with_error!(e, ApprovalError::AlreadyInstalled)
        }
        let config = ApprovalConfig {
            threshold: install_params.threshold,
            owner: install_params.owner,
        };
        e.storage().persistent().set(&key, &config);
        e.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    }

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        let key = config_key(&smart_account, context_rule.id);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(e, ApprovalError::NotInstalled)
        }
        e.storage().persistent().remove(&key);
    }
}

#[contractimpl]
impl ApprovalPolicyContract {
    /// Create a pending approval request for an over-threshold payment.
    /// Anyone may create a request (it moves no funds); only the owner can
    /// approve it, and `enforce` only consumes approved exact matches.
    pub fn request_payment(
        e: Env,
        smart_account: Address,
        context_rule_id: u32,
        to: Address,
        amount: i128,
    ) -> u64 {
        let config = get_config(&e, &smart_account, context_rule_id);
        if amount <= config.threshold {
            panic_with_error!(&e, ApprovalError::BelowThreshold)
        }
        let id: u64 = e
            .storage()
            .instance()
            .get(&ApprovalStorageKey::NextId)
            .unwrap_or(1);
        let req = PaymentRequest {
            smart_account,
            context_rule_id,
            to,
            amount,
            status: STATUS_PENDING,
            created_ledger: e.ledger().sequence(),
        };
        let key = ApprovalStorageKey::Request(id);
        e.storage().persistent().set(&key, &req);
        e.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        e.storage()
            .instance()
            .set(&ApprovalStorageKey::NextId, &(id + 1));
        id
    }

    /// Owner approves a pending request; the matching payment may then
    /// execute exactly once.
    pub fn approve(e: Env, request_id: u64) {
        Self::decide(&e, request_id, STATUS_APPROVED);
    }

    /// Owner rejects a pending request; it can never be consumed.
    pub fn reject(e: Env, request_id: u64) {
        Self::decide(&e, request_id, STATUS_REJECTED);
    }

    fn decide(e: &Env, request_id: u64, status: u32) {
        let key = ApprovalStorageKey::Request(request_id);
        let mut req: PaymentRequest = e
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(e, ApprovalError::RequestNotFound));
        let config = get_config(e, &req.smart_account, req.context_rule_id);
        config.owner.require_auth();
        if req.status != STATUS_PENDING {
            panic_with_error!(e, ApprovalError::RequestNotPending)
        }
        req.status = status;
        e.storage().persistent().set(&key, &req);
        e.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    }

    pub fn get_request(e: Env, request_id: u64) -> PaymentRequest {
        let key = ApprovalStorageKey::Request(request_id);
        e.storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&e, ApprovalError::RequestNotFound))
    }

    pub fn get_config(e: Env, smart_account: Address, context_rule_id: u32) -> ApprovalConfig {
        get_config(&e, &smart_account, context_rule_id)
    }

    /// Owner changes the approval threshold for one context rule.
    /// Only the configured owner may do this (`owner.require_auth()`).
    /// A threshold of 0 means every payment needs approval.
    pub fn set_threshold(
        e: Env,
        smart_account: Address,
        context_rule_id: u32,
        threshold: i128,
    ) {
        if threshold < 0 {
            panic_with_error!(&e, ApprovalError::InvalidThreshold)
        }
        let key = config_key(&smart_account, context_rule_id);
        let mut config = get_config(&e, &smart_account, context_rule_id);
        config.owner.require_auth();
        config.threshold = threshold;
        e.storage().persistent().set(&key, &config);
        e.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    }

    pub fn next_request_id(e: Env) -> u64 {
        e.storage()
            .instance()
            .get(&ApprovalStorageKey::NextId)
            .unwrap_or(1)
    }
}

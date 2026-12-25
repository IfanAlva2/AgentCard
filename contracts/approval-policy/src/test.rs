//! Unit tests for the approval-queue policy.
//!
//! Patterns follow `packages/accounts/src/policies/test/spending_limit.rs`:
//! a generated context rule with delegated signers, `transfer` auth
//! contexts, and `mock_all_auths` (so `smart_account.require_auth()` in
//! `install`/`enforce` and `owner.require_auth()` in
//! `request_payment`/`approve`/`reject`/`set_threshold` are satisfied).
//! Most tests prove queue semantics; `request_payment_requires_owner_auth`
//! additionally drops the mock to prove the owner authorization is really
//! demanded, and the spam tests prove `enforce` is insulated from other
//! accounts' queues by the exact-match index.
//! Fallible calls go through the generated client's `try_` variants so the
//! exact contract error code can be asserted and a failed call can be
//! followed by a successful one in the same test.
extern crate std;

use soroban_sdk::{
    auth::{Context, ContractContext},
    symbol_short,
    testutils::Address as _,
    Address, Env, Error, IntoVal, InvokeError, Vec,
};
use stellar_accounts::smart_account::{ContextRule, ContextRuleType, Signer};

use crate::contract::{
    ApprovalAccountParams, ApprovalError, ApprovalPolicyContract, ApprovalPolicyContractClient,
    STATUS_APPROVED, STATUS_EXECUTED, STATUS_PENDING, STATUS_REJECTED,
};

const RULE_ID: u32 = 1;
const THRESHOLD: i128 = 100;
/// Strictly above `THRESHOLD`, so it needs an approved queue request.
const AMOUNT: i128 = 150;

fn create_context_rule(e: &Env) -> ContextRule {
    create_context_rule_with_id(e, RULE_ID)
}

fn create_context_rule_with_id(e: &Env, id: u32) -> ContextRule {
    let mut signers = Vec::new(e);
    signers.push_back(Signer::Delegated(Address::generate(e)));
    signers.push_back(Signer::Delegated(Address::generate(e)));
    ContextRule {
        id,
        context_type: ContextRuleType::CallContract(Address::generate(e)),
        name: soroban_sdk::String::from_str(e, "rule"),
        signers,
        signer_ids: Vec::new(e),
        policies: Vec::new(e),
        policy_ids: Vec::new(e),
        valid_until: None,
    }
}

fn transfer_context(e: &Env, from: &Address, to: &Address, amount: i128) -> Context {
    let mut args = Vec::new(e);
    args.push_back(from.clone().into_val(e));
    args.push_back(to.clone().into_val(e));
    args.push_back(amount.into_val(e));
    Context::Contract(ContractContext {
        contract: Address::generate(e),
        fn_name: symbol_short!("transfer"),
        args,
    })
}

/// Registered contract + fresh smart account / owner / rule, not installed.
fn setup_uninstalled() -> (Env, Address, Address, Address, ContextRule) {
    let e = Env::default();
    let contract = e.register(ApprovalPolicyContract, ());
    let smart_account = Address::generate(&e);
    let owner = Address::generate(&e);
    let rule = create_context_rule(&e);
    e.mock_all_auths();
    (e, contract, smart_account, owner, rule)
}

/// Same as `setup_uninstalled`, with the policy installed at `THRESHOLD`.
fn setup() -> (Env, Address, Address, Address, ContextRule) {
    let (e, contract, smart_account, owner, rule) = setup_uninstalled();
    ApprovalPolicyContractClient::new(&e, &contract).install(
        &ApprovalAccountParams { threshold: THRESHOLD, owner: owner.clone() },
        &rule,
        &smart_account,
    );
    (e, contract, smart_account, owner, rule)
}

fn client<'a>(e: &'a Env, contract: &'a Address) -> ApprovalPolicyContractClient<'a> {
    ApprovalPolicyContractClient::new(e, contract)
}

/// `try_enforce` a `transfer(smart_account, to, amount)` under `rule`.
fn try_enforce_transfer(
    e: &Env,
    contract: &Address,
    smart_account: &Address,
    rule: &ContextRule,
    to: &Address,
    amount: i128,
) -> Result<(), Result<Error, InvokeError>> {
    let context = transfer_context(e, smart_account, to, amount);
    // `try_enforce` wraps the unit return in a conversion `Result`; flatten it.
    client(e, contract)
        .try_enforce(&context, &rule.signers, rule, smart_account)
        .map(|inner| inner.expect("enforce return conversion"))
}

fn assert_contract_error<T: core::fmt::Debug>(
    res: Result<T, Result<Error, InvokeError>>,
    expected: ApprovalError,
) {
    assert_eq!(res.unwrap_err(), Ok(Error::from_contract_error(expected as u32)));
}

#[test]
fn install_success_and_get_config() {
    let (e, contract, smart_account, owner, rule) = setup_uninstalled();
    let c = client(&e, &contract);

    c.install(
        &ApprovalAccountParams { threshold: THRESHOLD, owner: owner.clone() },
        &rule,
        &smart_account,
    );

    let config = c.get_config(&smart_account, &RULE_ID);
    assert_eq!(config.threshold, THRESHOLD);
    assert_eq!(config.owner, owner);
    assert_eq!(c.next_request_id(), 1);
}

#[test]
fn install_negative_threshold_rejected() {
    let (e, contract, smart_account, owner, rule) = setup_uninstalled();
    let c = client(&e, &contract);

    assert_contract_error(
        c.try_install(
            &ApprovalAccountParams { threshold: -1, owner: owner.clone() },
            &rule,
            &smart_account,
        ),
        ApprovalError::InvalidThreshold,
    );
    // Nothing was stored.
    assert_contract_error(c.try_get_config(&smart_account, &RULE_ID), ApprovalError::NotInstalled);
}

#[test]
fn install_twice_rejected() {
    let (e, contract, smart_account, owner, rule) = setup();
    let c = client(&e, &contract);

    assert_contract_error(
        c.try_install(
            &ApprovalAccountParams { threshold: THRESHOLD, owner },
            &rule,
            &smart_account,
        ),
        ApprovalError::AlreadyInstalled,
    );
}

#[test]
fn request_payment_below_or_at_threshold_rejected() {
    let (e, contract, smart_account, _owner, _rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);

    for amount in [0, THRESHOLD - 1, THRESHOLD] {
        assert_contract_error(
            c.try_request_payment(&smart_account, &RULE_ID, &to, &amount),
            ApprovalError::BelowThreshold,
        );
    }
    // No request was created.
    assert_eq!(c.next_request_id(), 1);
}

#[test]
fn request_payment_creates_pending_request() {
    let (e, contract, smart_account, _owner, _rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);

    let id = c.request_payment(&smart_account, &RULE_ID, &to, &AMOUNT);
    assert_eq!(id, 1);
    assert_eq!(c.next_request_id(), 2);

    let req = c.get_request(&id);
    assert_eq!(req.smart_account, smart_account);
    assert_eq!(req.context_rule_id, RULE_ID);
    assert_eq!(req.to, to);
    assert_eq!(req.amount, AMOUNT);
    assert_eq!(req.status, STATUS_PENDING);
    assert_eq!(req.created_ledger, e.ledger().sequence());
}

#[test]
fn enforce_at_or_below_threshold_needs_no_approval() {
    let (e, contract, smart_account, _owner, rule) = setup();
    let to = Address::generate(&e);

    for amount in [0, THRESHOLD - 1, THRESHOLD] {
        try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, amount)
            .expect("at/below threshold must execute directly");
    }
}

#[test]
fn enforce_over_threshold_without_approval_fails() {
    let (e, contract, smart_account, _owner, rule) = setup();
    let to = Address::generate(&e);

    assert_contract_error(
        try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT),
        ApprovalError::ApprovalRequired,
    );
}

#[test]
fn approve_then_enforce_consumes_exact_match_once() {
    let (e, contract, smart_account, _owner, rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);

    let id = c.request_payment(&smart_account, &RULE_ID, &to, &AMOUNT);
    // Pending is not enough.
    assert_contract_error(
        try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT),
        ApprovalError::ApprovalRequired,
    );

    c.approve(&id);
    assert_eq!(c.get_request(&id).status, STATUS_APPROVED);

    try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT)
        .expect("approved exact match must execute");
    assert_eq!(c.get_request(&id).status, STATUS_EXECUTED);

    // One approval authorizes exactly one payment: the second identical
    // payment has nothing left to consume.
    assert_contract_error(
        try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT),
        ApprovalError::ApprovalRequired,
    );
    assert_eq!(c.get_request(&id).status, STATUS_EXECUTED);
}

#[test]
fn enforce_wrong_amount_fails_and_does_not_consume() {
    let (e, contract, smart_account, _owner, rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);

    let id = c.request_payment(&smart_account, &RULE_ID, &to, &AMOUNT);
    c.approve(&id);

    for wrong in [AMOUNT - 1, AMOUNT + 1] {
        assert_contract_error(
            try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, wrong),
            ApprovalError::ApprovalRequired,
        );
    }
    // The approval survived the mismatched attempts.
    assert_eq!(c.get_request(&id).status, STATUS_APPROVED);
    try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT)
        .expect("exact amount must still execute after wrong-amount attempts");
    assert_eq!(c.get_request(&id).status, STATUS_EXECUTED);
}

#[test]
fn enforce_wrong_recipient_fails_and_does_not_consume() {
    let (e, contract, smart_account, _owner, rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);
    let other = Address::generate(&e);

    let id = c.request_payment(&smart_account, &RULE_ID, &to, &AMOUNT);
    c.approve(&id);

    assert_contract_error(
        try_enforce_transfer(&e, &contract, &smart_account, &rule, &other, AMOUNT),
        ApprovalError::ApprovalRequired,
    );
    assert_eq!(c.get_request(&id).status, STATUS_APPROVED);
    try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT)
        .expect("exact recipient must still execute after wrong-recipient attempt");
    assert_eq!(c.get_request(&id).status, STATUS_EXECUTED);
}

#[test]
fn reject_then_enforce_fails() {
    let (e, contract, smart_account, _owner, rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);

    let id = c.request_payment(&smart_account, &RULE_ID, &to, &AMOUNT);
    c.reject(&id);
    assert_eq!(c.get_request(&id).status, STATUS_REJECTED);

    assert_contract_error(
        try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT),
        ApprovalError::ApprovalRequired,
    );
    // A decided request cannot be decided again.
    assert_contract_error(c.try_approve(&id), ApprovalError::RequestNotPending);
    assert_contract_error(c.try_reject(&id), ApprovalError::RequestNotPending);
    assert_eq!(c.get_request(&id).status, STATUS_REJECTED);
}

#[test]
fn set_threshold_changes_threshold() {
    let (e, contract, smart_account, owner, rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);

    // Raise the threshold above AMOUNT: it now pays directly and can no
    // longer even be queued.
    c.set_threshold(&smart_account, &RULE_ID, &(AMOUNT + 50));
    let config = c.get_config(&smart_account, &RULE_ID);
    assert_eq!(config.threshold, AMOUNT + 50);
    assert_eq!(config.owner, owner);
    assert_contract_error(
        c.try_request_payment(&smart_account, &RULE_ID, &to, &AMOUNT),
        ApprovalError::BelowThreshold,
    );
    try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT)
        .expect("payment under the raised threshold must execute directly");

    // Threshold 0: every positive payment needs approval.
    c.set_threshold(&smart_account, &RULE_ID, &0);
    assert_eq!(c.get_config(&smart_account, &RULE_ID).threshold, 0);
    assert_contract_error(
        try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, 1),
        ApprovalError::ApprovalRequired,
    );
    let id = c.request_payment(&smart_account, &RULE_ID, &to, &1);
    c.approve(&id);
    try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, 1)
        .expect("approved payment must execute at threshold 0");
}

#[test]
fn set_threshold_negative_rejected() {
    let (e, contract, smart_account, _owner, _rule) = setup();
    let c = client(&e, &contract);

    assert_contract_error(
        c.try_set_threshold(&smart_account, &RULE_ID, &-1),
        ApprovalError::InvalidThreshold,
    );
    assert_eq!(c.get_config(&smart_account, &RULE_ID).threshold, THRESHOLD);
}

#[test]
fn request_payment_requires_owner_auth() {
    let (e, contract, smart_account, owner, _rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);

    // Drop the auth mock: without the owner's authorization the request
    // must fail and create nothing (an outsider cannot spam the queue).
    e.set_auths(&[]);
    assert!(c
        .try_request_payment(&smart_account, &RULE_ID, &to, &AMOUNT)
        .is_err());
    assert_eq!(c.next_request_id(), 1);

    // With auths mocked again it succeeds, and the authorization the
    // contract demanded was the owner's.
    e.mock_all_auths();
    let id = c.request_payment(&smart_account, &RULE_ID, &to, &AMOUNT);
    assert_eq!(id, 1);
    assert_eq!(e.auths().len(), 1);
    assert_eq!(e.auths()[0].0, owner);
}

#[test]
fn spam_from_other_account_does_not_block_or_consume() {
    let (e, contract, smart_account, _owner, rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);

    // A second pool on the same contract, same rule id, same recipient
    // and amount — the worst case for a global-scan design.
    let other_account = Address::generate(&e);
    let other_owner = Address::generate(&e);
    let other_rule = create_context_rule(&e);
    c.install(
        &ApprovalAccountParams { threshold: THRESHOLD, owner: other_owner },
        &other_rule,
        &other_account,
    );
    let mut other_approved = std::vec::Vec::new();
    for i in 0..25 {
        let id = c.request_payment(&other_account, &RULE_ID, &to, &AMOUNT);
        if i % 2 == 0 {
            c.approve(&id);
            other_approved.push(id);
        }
    }

    // Our identical payment still needs OUR approval: the other pool's
    // approved requests do not authorize it.
    assert_contract_error(
        try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT),
        ApprovalError::ApprovalRequired,
    );

    // And once approved, it executes and consumes only our request,
    // however large the other pool's queue grew (exact-match index, no
    // global scan).
    let id = c.request_payment(&smart_account, &RULE_ID, &to, &AMOUNT);
    c.approve(&id);
    try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT)
        .expect("own approved exact match must execute despite other-account spam");
    assert_eq!(c.get_request(&id).status, STATUS_EXECUTED);
    for other_id in other_approved {
        assert_eq!(c.get_request(&other_id).status, STATUS_APPROVED);
    }
    // Nothing of ours remains approved.
    assert_contract_error(
        try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT),
        ApprovalError::ApprovalRequired,
    );
}

#[test]
fn pending_spam_same_tuple_does_not_block_approved() {
    let (e, contract, smart_account, _owner, rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);

    // Many pending identical requests; approve only the last. Pending
    // entries are never indexed, so enforce goes straight to the one
    // approved id and leaves the rest pending.
    let mut ids = std::vec::Vec::new();
    for _ in 0..20 {
        ids.push(c.request_payment(&smart_account, &RULE_ID, &to, &AMOUNT));
    }
    let approved_id = *ids.last().unwrap();
    c.approve(&approved_id);
    try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT)
        .expect("approved exact match must execute despite pending spam");
    assert_eq!(c.get_request(&approved_id).status, STATUS_EXECUTED);
    for id in &ids[..ids.len() - 1] {
        assert_eq!(c.get_request(id).status, STATUS_PENDING);
    }
}

#[test]
fn two_identical_approvals_authorize_two_payments() {
    let (e, contract, smart_account, _owner, rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);

    let first = c.request_payment(&smart_account, &RULE_ID, &to, &AMOUNT);
    let second = c.request_payment(&smart_account, &RULE_ID, &to, &AMOUNT);
    c.approve(&first);
    c.approve(&second);

    try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT)
        .expect("first identical approval must execute");
    try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT)
        .expect("second identical approval must execute");
    assert_eq!(c.get_request(&first).status, STATUS_EXECUTED);
    assert_eq!(c.get_request(&second).status, STATUS_EXECUTED);
    // Both consumed: a third identical payment has no approval left.
    assert_contract_error(
        try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT),
        ApprovalError::ApprovalRequired,
    );
}

#[test]
fn rejected_then_identical_rerequest_can_be_approved() {
    let (e, contract, smart_account, _owner, rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);

    let rejected = c.request_payment(&smart_account, &RULE_ID, &to, &AMOUNT);
    c.reject(&rejected);
    assert_contract_error(
        try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT),
        ApprovalError::ApprovalRequired,
    );

    // An identical re-request is a brand-new request; approving it works
    // and the rejected entry never becomes consumable.
    let retry = c.request_payment(&smart_account, &RULE_ID, &to, &AMOUNT);
    c.approve(&retry);
    try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT)
        .expect("approved identical re-request must execute");
    assert_eq!(c.get_request(&retry).status, STATUS_EXECUTED);
    assert_eq!(c.get_request(&rejected).status, STATUS_REJECTED);
}

#[test]
fn threshold_is_per_rule() {
    let (e, contract, smart_account, owner, rule) = setup();
    let c = client(&e, &contract);
    let to = Address::generate(&e);

    // Second rule on the same account with a much lower threshold.
    let rule2 = create_context_rule_with_id(&e, 2);
    c.install(
        &ApprovalAccountParams { threshold: 10, owner: owner.clone() },
        &rule2,
        &smart_account,
    );

    // 50 is at/below rule 1's threshold (direct, cannot be queued) but
    // above rule 2's (must be queued and approved).
    assert_contract_error(
        c.try_request_payment(&smart_account, &RULE_ID, &to, &50),
        ApprovalError::BelowThreshold,
    );
    try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, 50)
        .expect("50 under rule 1 threshold must execute directly");
    assert_contract_error(
        try_enforce_transfer(&e, &contract, &smart_account, &rule2, &to, 50),
        ApprovalError::ApprovalRequired,
    );
    let id = c.request_payment(&smart_account, &2, &to, &50);
    c.approve(&id);
    try_enforce_transfer(&e, &contract, &smart_account, &rule2, &to, 50)
        .expect("approved 50 under rule 2 must execute");

    // An approval under rule 2 does not authorize the same payment
    // under rule 1.
    let id2 = c.request_payment(&smart_account, &2, &to, &AMOUNT);
    c.approve(&id2);
    assert_contract_error(
        try_enforce_transfer(&e, &contract, &smart_account, &rule, &to, AMOUNT),
        ApprovalError::ApprovalRequired,
    );
    try_enforce_transfer(&e, &contract, &smart_account, &rule2, &to, AMOUNT)
        .expect("approved amount under its own rule must execute");
}

#[test]
fn get_missing_records_fail() {
    let (e, contract, smart_account, _owner, _rule) = setup_uninstalled();
    let c = client(&e, &contract);

    assert_contract_error(c.try_get_request(&999), ApprovalError::RequestNotFound);
    assert_contract_error(c.try_get_config(&smart_account, &RULE_ID), ApprovalError::NotInstalled);
}

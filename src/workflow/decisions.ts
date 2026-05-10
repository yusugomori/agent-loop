import type { PlanReviewDecision, ReviewDecision, VerificationReport } from "../schemas/index.js";

export type ReviewNextAction = "done" | "implement" | "plan" | "research" | "requirements" | "stop";

export function isPlanGateApproved(decision: PlanReviewDecision): boolean {
  return decision.verdict === "approved" && decision.next_action === "implement";
}

export function decideAfterPlanGate(
  decision: PlanReviewDecision
): "implement" | "plan" | "research" | "stop" {
  if (isPlanGateApproved(decision)) {
    return "implement";
  }

  if (decision.next_action === "revise_plan") {
    return "plan";
  }
  if (decision.next_action === "needs_research") {
    return "research";
  }

  return "stop";
}

export function decideAfterReview(
  review: ReviewDecision,
  verification: VerificationReport
): ReviewNextAction {
  if (hasBlockingRisk(verification)) {
    return "stop";
  }

  if (review.verdict === "approved" && verification.ok) {
    return "done";
  }

  if (review.verdict === "approved" && !verification.ok) {
    return "implement";
  }

  if (review.verdict === "changes_requested") {
    return "implement";
  }
  if (review.verdict === "needs_plan") {
    return "plan";
  }
  if (review.verdict === "needs_research") {
    return "research";
  }
  if (review.verdict === "needs_requirements") {
    return "requirements";
  }

  return "stop";
}

export function hasBlockingRisk(verification: VerificationReport): boolean {
  const maybeVerification = verification as Partial<VerificationReport>;
  return (maybeVerification.blocking_risk_flags ?? []).length > 0;
}

import { DAY, SUPPLY } from "@waffles/shared/solana";
import { supplyPercentage } from "../ux";
import type { Raise, Stage } from "./chain";

export const stageLabels: Record<Stage, string> = {
  raising: "Raising",
  "goal-met": "Goal met",
  ready: "Goal met",
  trading: "Trading in pool",
};
export const progressPct = ({
  raised,
  goal,
}: Pick<Raise, "raised" | "goal">) =>
  goal > 0n ? Number((raised * 10_000n) / goal) / 100 : 0;
export function lockSummary(
  raise: Pick<Raise, "lockedTokens" | "lockSeconds">,
) {
  if (raise.lockedTokens <= 0n) return "No creator tokens locked";
  const days = Math.round(raise.lockSeconds / DAY);
  return `${supplyPercentage(raise.lockedTokens, SUPPLY)} of token supply locked for ${days} ${days === 1 ? "day" : "days"} after the goal`;
}

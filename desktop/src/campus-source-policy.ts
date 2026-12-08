import { sourceTier } from "../../lib/source-policy.ts";
import { departmentHtmlBoards } from "./department-board-registry.ts";

export function campusSourceTier(address: string) {
  const tier = sourceTier(address);
  if (tier !== "excluded") return tier;
  const url = new URL(address);
  if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
    departmentHtmlBoards.some(board => board.host === url.hostname && board.path === url.pathname)) return "institutional";
  return tier;
}

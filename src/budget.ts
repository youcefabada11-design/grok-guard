import { GrokError } from "./errors.ts";

export interface Reservation {
  /** Replaces the held amount with what the call really cost. Zero gives it all back. */
  settle(actualUsd: number): void | Promise<void>;
}

/** Implement this over your own database to share one limit between servers. `reserve` must be atomic. */
export interface Budget {
  /** Holds money for a call that is about to be sent. Rejects with a "budget" GrokError when it does not fit. */
  reserve(estimateUsd: number): Reservation | Promise<Reservation>;
}

export interface MemoryBudget extends Budget {
  readonly limitUsd: number;
  readonly spentUsd: number;
  /** Held for calls that have not finished. */
  readonly reservedUsd: number;
  readonly remainingUsd: number;
}

/** Room for floating point error, far below the price of one token. */
const ROUNDING_USD = 1e-9;

/** A spending limit for this process. Calls running at the same time share it. */
export function createBudget(options: { limitUsd: number; spentUsd?: number }): MemoryBudget {
  const { limitUsd } = options;
  let spent = options.spentUsd ?? 0;
  let reserved = 0;
  if (!(limitUsd >= 0) || !(spent >= 0)) throw new GrokError("config", "limitUsd and spentUsd must be zero or more.");

  const remaining = () => Math.max(0, limitUsd - spent - reserved);
  return {
    limitUsd,
    get spentUsd() {
      return spent;
    },
    get reservedUsd() {
      return reserved;
    },
    get remainingUsd() {
      return remaining();
    },
    reserve(estimateUsd) {
      if (!(estimateUsd <= remaining() + ROUNDING_USD)) {
        throw new GrokError(
          "budget",
          `This call could cost $${estimateUsd.toFixed(4)}, and $${remaining().toFixed(4)} of the $${limitUsd.toFixed(2)} limit is left.`,
        );
      }
      reserved += estimateUsd;
      let isOpen = true;
      return {
        settle(actualUsd) {
          if (!isOpen) return;
          isOpen = false;
          reserved = Math.max(0, reserved - estimateUsd);
          spent += actualUsd;
        },
      };
    },
  };
}

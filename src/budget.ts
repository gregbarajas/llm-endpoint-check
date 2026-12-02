// A hard cap on HTTP requests for one run. Every attempt counts, retries included, so a
// misbehaving endpoint can't turn a small run into a large bill.

export class BudgetExceededError extends Error {
  constructor(readonly max: number) {
    super(`request budget exhausted (--max-requests ${max})`);
    this.name = "BudgetExceededError";
  }
}

export class RequestBudget {
  used = 0;

  constructor(readonly max: number) {}

  take(): void {
    if (this.used >= this.max) throw new BudgetExceededError(this.max);
    this.used++;
  }
}

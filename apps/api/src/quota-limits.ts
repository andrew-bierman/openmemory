// A limit that is not a finite number would be coerced or compare as false, so a
// quota is rejected rather than read as zero or as unlimited.

export function assertWriteQuotaLimits(quota: {
  maxMemories: number;
  dailyWrites: number;
}) {
  if (
    !Number.isFinite(quota.maxMemories) ||
    !Number.isFinite(quota.dailyWrites) ||
    quota.maxMemories < 0 ||
    quota.dailyWrites < 0
  ) {
    throw new TypeError("A quota needs maxMemories and dailyWrites");
  }
}

export function assertFiniteQuotaAmount(name: string, value: number) {
  if (!Number.isFinite(value)) {
    throw new TypeError(`A quota needs a finite ${name}`);
  }
}

/** Only an explicit `null` says that the caller has already charged. */
export function assertQuotaOrNull(quota: unknown) {
  if (quota === undefined) throw new TypeError("A quota or null is required");
}

const markets = [
  { network: 'ethereum', chainId: 1, asset: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', pool: '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2' },
  { network: 'base', chainId: 8453, asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', pool: '0xa238dd80c259a72e81d7e4664a9801593f98d1c5' },
];

export async function usdcReserves(request = fetch, now = Date.now) {
  return Promise.all(markets.map(async ({ network, chainId, asset, pool }) => {
    const market = { network, source: 'https://www.bitpont.com/earn/' + network + '/aave/usdc/' };
    const unavailable = { ...market, status: 'unavailable' };
    try {
      const response = await request('https://www.bitpont.com/api/v1/read/aave.reserve?network=' + network, {
        signal: AbortSignal.timeout(8000), redirect: 'error',
      });
      if (!response.ok) return unavailable;
      const { resource, state, freshness, data: d } = await response.json();
      if (resource !== 'aave.reserve' || state !== 'available' || freshness !== 'observed'
        || d?.chainId !== chainId || d.asset !== asset || d.pool !== pool || d.decimals !== 6
        || !Number.isSafeInteger(d.blockTimestampMs)
        || ![d.apy, d.variableBorrowApr].every(n => Number.isFinite(n) && n >= 0)
        || ![d.active, d.paused, d.frozen, d.borrowEnabled].every(flag => typeof flag === 'boolean')
        || typeof d.liquidity !== 'string' || !/^\d{1,78}$/.test(d.liquidity)) return unavailable;

      const age = now() - d.blockTimestampMs;
      if (age > 300000 || age < -30000) return { ...market, status: 'stale' };
      // Keep all six USDC decimals even above Number.MAX_SAFE_INTEGER.
      const units = d.liquidity.padStart(7, '0');
      return {
        ...market, status: 'observed', blockTimestampMs: d.blockTimestampMs,
        supplyApyPct: d.apy, variableBorrowAprPct: d.variableBorrowApr,
        availableUsdc: units.slice(0, -6) + '.' + units.slice(-6),
        active: d.active, paused: d.paused, frozen: d.frozen, borrowEnabled: d.borrowEnabled,
      };
    } catch {
      return unavailable;
    }
  }));
}

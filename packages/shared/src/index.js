export function envelope(data, options) {
    return {
        ok: true,
        data,
        meta: {
            generated_at: new Date().toISOString(),
            cursor: options?.cursor ?? null,
            cache: {
                hit: options?.cache?.hit ?? false,
                ttl: options?.cache?.ttl ?? 0
            }
        }
    };
}
export function notInvestmentAdviceText() {
    return "This site is not endorsed by any data provider. Information only; not investment advice.";
}

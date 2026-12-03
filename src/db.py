"""D1 access. Plain SQL, results as lists of dicts."""


async def all(env, sql: str, *params) -> list[dict]:
    result = await env.DB.prepare(sql).bind(*params).all()
    return result.results


async def first(env, sql: str, *params) -> dict | None:
    rows = await all(env, sql, *params)
    return rows[0] if rows else None


async def run(env, sql: str, *params) -> None:
    await env.DB.prepare(sql).bind(*params).run()


async def batch(env, statements: list[tuple[str, tuple]]) -> None:
    """Run statements in one transaction: all apply or none do."""
    await env.DB.batch([env.DB.prepare(sql).bind(*params) for sql, params in statements])

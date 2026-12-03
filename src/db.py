"""D1 access. Plain SQL, results as lists of dicts."""


async def all(env, sql: str, *params) -> list[dict]:
    result = await env.DB.prepare(sql).bind(*params).all()
    return result.results


async def run(env, sql: str, *params) -> None:
    await env.DB.prepare(sql).bind(*params).run()

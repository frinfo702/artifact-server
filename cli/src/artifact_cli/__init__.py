"""artifact: CLI for the artifact server. Configured by ARTIFACT_URL and ARTIFACT_TOKEN."""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from importlib.metadata import version


def post(path: str, body: dict) -> dict:
    try:
        base, token = os.environ["ARTIFACT_URL"].rstrip("/"), os.environ["ARTIFACT_TOKEN"]
    except KeyError as e:
        sys.exit(f"artifact: set {e.args[0]}")
    request = urllib.request.Request(
        f"{base}/api{path}",
        data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request) as res:
            return json.load(res)
    except urllib.error.HTTPError as e:
        data = json.loads(e.read() or b"{}")
        sys.exit(f"artifact: {data.get('error') or data.get('detail') or e.reason}")
    except urllib.error.URLError as e:
        sys.exit(f"artifact: cannot reach {base}: {e.reason}")


def commit(args: argparse.Namespace) -> None:
    result = post("/commit", {"artifact_id": args.artifact_id, "message": args.message})
    print(f"#{result['checkpoint']} {result['title']}\n{result['review_url']}")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="artifact", description=__doc__)
    parser.add_argument("--version", action="version", version=version("artifact-cli"))
    commands = parser.add_subparsers(required=True)

    p = commands.add_parser("commit", help="keep an artifact's current draft as a numbered checkpoint")
    p.add_argument("artifact_id")
    p.add_argument("-m", "--message", required=True, help="what changed")
    p.set_defaults(run=commit)

    args = parser.parse_args(argv)
    args.run(args)

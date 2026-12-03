"""artifact: CLI for the artifact server. Configured by ARTIFACT_URL and ARTIFACT_TOKEN."""

import argparse
from importlib.metadata import version


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="artifact", description=__doc__)
    parser.add_argument("--version", action="version", version=version("artifact-cli"))
    parser.parse_args(argv)
    parser.print_help()

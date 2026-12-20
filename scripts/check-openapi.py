"""Validate the API document and local references without production services."""
from pathlib import Path

import yaml


def validate() -> None:
    spec = yaml.safe_load(Path("docs/openapi.yml").read_text(encoding="utf-8"))
    if spec.get("openapi") != "3.0.3":
        raise ValueError("Expected OpenAPI 3.0.3")

    def visit(node: object) -> None:
        if isinstance(node, dict):
            reference = node.get("$ref")
            if isinstance(reference, str) and reference.startswith("#/"):
                current = spec
                for part in reference[2:].split("/"):
                    part = part.replace("~1", "/").replace("~0", "~")
                    if part not in current:
                        raise ValueError(f"Broken OpenAPI reference: {reference}")
                    current = current[part]
            for value in node.values():
                visit(value)
        elif isinstance(node, list):
            for value in node:
                visit(value)

    visit(spec)
    print(f"OpenAPI OK: {len(spec.get('paths', {}))} paths")


if __name__ == "__main__":
    validate()

"""Trusted adapters only: never load modules named by a request."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from functools import partial
from typing import Literal, TypeVar

from fastapi import HTTPException
from pydantic import BaseModel

from . import ai, analysis, java, refactor, scripts

Operation = Literal[
    "parse", "analyze", "explain", "review", "refactor", "apply", "validate"
]


class Capabilities(BaseModel):
    language: str
    parser: str
    analysis_types: dict[str, str]
    operations: list[Operation]


class Catalog(BaseModel):
    success: Literal[True] = True
    data: list[Capabilities]
    error: None = None


@dataclass(frozen=True)
class Adapter:
    parser: str
    tools: Mapping[str, str]
    parse: Callable[[analysis.Source], analysis.Report]
    explain: Callable[[ai.Request], dict] | None = None
    review: Callable[[ai.Request], dict] | None = None
    refactor_plan: Callable[[refactor.PlanRequest], refactor.Response] | None = None
    apply: Callable[[refactor.Apply], refactor.Response] | None = None
    validate: Callable[[str, str], refactor.Validation] | None = None

    def capabilities(self, language: str) -> Capabilities:
        operations: list[Operation] = ["parse"]
        if self.tools:
            operations.append("analyze")
        if self.explain:
            operations.append("explain")
        if self.review:
            operations.append("review")
        if self.refactor_plan:
            operations.append("refactor")
        if self.apply:
            operations.append("apply")
        if self.validate:
            operations.append("validate")
        return Capabilities(
            language=language,
            parser=self.parser,
            analysis_types=dict(self.tools),
            operations=operations,
        )


java_validate = partial(refactor.validate, scan=java.scan, parser=java.PARSER)
java_apply = partial(refactor.propose, validate=java_validate)
java_explain = partial(ai.explain, scan=java.scan)
ADAPTERS = {
    **{
        name: Adapter(
            parser="typescript",
            tools={"bugs": "eslint", "complexity": "eslint"},
            parse=scripts.analyze,
        )
        for name in ("javascript", "typescript")
    },
    "java": Adapter(
        parser=java.PARSER,
        tools=java.TOOLS,
        parse=java.analyze,
        explain=java_explain,
        review=java_explain,
        validate=java_validate,
        apply=java_apply,
        refactor_plan=partial(refactor.plan, scan=java.scan, propose=java_apply),
    ),
    "python": Adapter(
        parser="ast",
        tools=analysis.TOOLS,
        parse=analysis.analyze,
        explain=ai.explain,
        review=ai.explain,
        refactor_plan=refactor.plan,
        apply=refactor.propose,
        validate=refactor.validate,
    ),
}


def resolve(language: str) -> Adapter:
    if language not in ADAPTERS:
        raise HTTPException(422, "Unsupported language. See /api/v1/languages.")
    return ADAPTERS[language]


T = TypeVar("T")


def require(handler: T | None) -> T:
    if handler is None:
        raise HTTPException(422, "Unsupported operation for this language.")
    return handler

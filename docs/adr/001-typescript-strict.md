# ADR-001: TypeScript everywhere, strict mode

- Status: accepted
- Date: 2026-12-08
- Requirement: NFR-MNT-01

## Context

The API, register and shared calculations must agree, and money bugs are expensive.

## Decision

Use TypeScript for the API, web app and shared package, with `strict`, `noUncheckedIndexedAccess`,
`exactOptionalPropertyTypes` and `verbatimModuleSyntax`. No `any`; narrow `unknown` instead.

## Consequences

Shared types and Zod schemas keep client and server aligned. Some third-party types need explicit
narrowing. Build steps are required before running compiled packages.

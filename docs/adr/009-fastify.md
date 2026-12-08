# ADR-009: API framework: Fastify

- Status: accepted
- Date: 2026-12-08
- Requirement: section 12.2
- Supersedes: the open question "Fastify or NestJS"

## Context

The API is mostly validated routes, role checks and transactional services. It must be easy to test
and quick to learn.

## Decision

Use Fastify 5 with explicit route modules, shared Zod schemas and small service modules. Logging uses
Pino, request ids are generated per request, and errors are translated by one error handler.

## Consequences

Routes stay thin and services hold all business rules. There is no framework dependency-injection
container; dependencies are passed explicitly. Fastify plugins provide CORS, rate limiting and auth
in later milestones.

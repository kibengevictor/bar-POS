# ADR-007: Browser print first, print agent second

- Status: accepted
- Date: 2026-12-08
- Requirement: FR-PRN-01, FR-PRN-03

## Context

The pilot must print receipts without requiring a specific printer, and cheap Bluetooth printers are
unreliable from browsers.

## Decision

Version 1 prints an 80 mm receipt page from the browser. The first hardware enhancement is a small
local print agent that sends ESC/POS to a USB or TCP 9100 printer and kicks the cash drawer. Browser
print remains the fallback.

## Consequences

Any printer the operating system can see works on day one. Silent printing and automatic drawer
kick need the agent. Bluetooth-only printers are not a supported path for v1.

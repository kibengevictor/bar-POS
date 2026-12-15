# 026 - Local ESC/POS print agent and cash drawer

- Status: Accepted
- Date: 2026-12-15
- Implements: [ADR-007](007-browser-print-first.md)
- Requirement: FR-PRN-01, FR-PRN-02, FR-PRN-03

## Context

Browser printing works with any printer the operating system can see, but it cannot silently print a
receipt or kick the cash drawer. The pilot needs a supported hardware path for an 80 mm thermal
printer without exposing the printer directly to the public network or relying on a particular
browser. Bluetooth-only printers remain unreliable from browsers and are not a supported v1 path.

## Decision

- Add a separate `@barpos/print-agent` process that runs on the till or a small machine on the same
  LAN. It listens on `127.0.0.1:9101` by default.
- Expose three small HTTP routes: `GET /health`, `POST /print/receipt` and `POST /drawer/open`. The
  receipt and drawer body schemas live in `@barpos/shared` so the web app and agent validate the same
  contract.
- Support raw TCP printers on port 9100 and file device output such as `/dev/usb/lp0`. Convert the
  receipt job to ESC/POS in the agent, defaulting to 48 characters for 80 mm paper.
- Keep the agent stateless apart from a print queue that serializes jobs. Return a structured error
  when no printer is configured or when the device/network printer rejects the job.
- Restrict browser origins with `PRINT_AGENT_ORIGINS` and optionally require
  `Authorization: Bearer <PRINT_AGENT_TOKEN>` for print and drawer requests. Health remains readable
  so the settings screen can diagnose connectivity.
- Keep browser printing as the fallback. The web app stores the agent URL, token and behaviour flags
  in local browser storage. The agent is opt-in.
- Send the drawer kick only when the operator enabled it and the completed sale contains a confirmed
  cash payment. Refunds print but do not open the drawer. A manual drawer test is available in
  **Register and cash**.
- Do not put printer credentials or ESC/POS details in the API database. The agent is local
  infrastructure, not a server-side feature.

## Consequences

- Receipts can print without the browser print dialog, and the cash drawer works when connected to
  the receipt printer's drawer port.
- The agent must be installed and kept running on or near the till. Its address and token are
  device-local settings, so each browser profile is configured once.
- A missing or failed agent never blocks a sale. The operator sees the error and can still use
  browser print.
- LAN printer traffic is plain TCP. The agent should run on a trusted local network and must not be
  exposed to the internet.

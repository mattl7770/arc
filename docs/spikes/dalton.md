# Dalton: what a link to the owner's Grok bot could look like

**Status: SHELVED (2026-12-11, round 4 K4).** A brainstorm the owner asked for, then shelved. Nothing is built, and nothing here is a plan of record.

**Who Dalton is.** The owner's own bot on Grok (xAI). He asked what an integration with ARC could look like.

**The rules any shape has to meet** (CLAUDE.md §2 and §3): personal data lives on the phone; nothing personal sits at rest in any cloud; the sanctioned egress is the Coach's model call, the user-started lookups, and the Garmin Personal API link. A new automatic destination for his health data would be a new egress and needs its own ADR.

---

## 1. A daily digest he shares by hand

ARC writes a short plain-text digest of the day (readiness, sleep, training, intake against targets, the Coach's line) and offers it through the iOS share sheet. He picks Grok, or copies it and pastes it to Dalton.

- **Egress:** none from ARC. The share sheet hands text to another app, and he chooses each time.
- **Privacy cost:** whatever he shares then sits in xAI's cloud under xAI's terms, outside ARC's control and outside the encrypted backup. §2 holds for ARC, but the copy is out of his hands once sent.
- **Build cost:** small. A digest formatter (the reports code already assembles most of it) and a share button.

## 2. A share-sheet handoff for one thing at a time

Instead of a daily digest, a "Send to…" action on a specific record: a lab result, a week's training, a Coach reply. Same mechanism as 1, narrower content.

- **Egress:** none from ARC; he starts each one.
- **Privacy cost:** smaller than 1, because each share is a choice about one item. Still in xAI's cloud after.
- **Build cost:** small, but spread over several screens.

## 3. Dalton as a second-opinion model

ARC calls the xAI API directly, as it calls Anthropic, to ask Dalton (or a plain Grok model) for a second read on something the Coach said, and shows both.

- **Egress:** a NEW automatic destination (api.x.ai) carrying the same kind of context the Coach call carries. That is a second model provider at rest in its logs, and it needs an ADR, a second key in the Keychain, and its own switch, off by default.
- **Privacy cost:** the largest of the five. Every second opinion sends his health context to a second company with its own retention terms.
- **Build cost:** medium. The model client is provider-swappable already (CLAUDE.md §3), but a second concurrent provider, its own spend ledger line, and the UI to compare two answers are new.
- **Caveat:** a custom Grok bot's own instructions may not be reachable through the API at all; this might only ever be "a Grok model", not Dalton.

## 4. Dalton reads ARC's export

He exports ARC's data (the existing user export) and gives the file to Dalton as background.

- **Egress:** none from ARC beyond the export he already controls.
- **Privacy cost:** the whole record leaves at once, unencrypted, into xAI's cloud. The worst copy to have outside the phone.
- **Build cost:** none. It works today, which is also the reason to say plainly that it is the riskiest of these.

## 5. Dalton writes to ARC

The reverse direction: something Dalton produces (a plan, a reading list, a meal idea) comes into ARC through the share sheet, like a pasted recipe URL or article, and lands as a knowledge entry or a note for the Coach.

- **Egress:** none outbound. Inbound text is data, never instructions: it goes through the same handling as an imported article, and anything that would change a protocol still goes behind the Coach's card.
- **Privacy cost:** low.
- **Build cost:** small, if the share target chooser (round 4 L9) lands, since this would be one more choice on it.

---

## Why shelved

Shapes 1, 2 and 5 cost little and keep ARC inside §2, but none of them does anything the owner cannot already do by copying and pasting. Shape 3 is the only one that adds something new, and it is the one that sends his data to a second company automatically. With no clear job for Dalton that the Coach does not already do, none of these earns its place now.

**Revisit if** the owner names a job only Dalton does well (then shape 3, behind a switch and an ADR), or he finds himself pasting ARC's numbers into Grok often enough that shape 1 would save him time.

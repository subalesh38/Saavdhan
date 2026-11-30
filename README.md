# Saavdhan

**Saavdhan** (सावधान, "be careful") is a voice-first scam shield that an Indian bank plugs into its payment system to
protect customers aged 60 and above. It watches how money leaves a senior's account. When a payment looks risky, it
pauses the money and **phones someone the senior trusts**, in their own language, before anything is lost.

---

## 1. Why Saavdhan exists

### The problem
Most money lost by older people to fraud is not stolen by hacking. **They are persuaded to send it themselves.**

- **Investment scams.** A stranger adds the senior to a WhatsApp or Telegram "trading tips" group and shows fake
  profits. The senior is told to "invest" more, in instalments, to new accounts.
- **Impersonation scams.** A caller pretending to be police, CBI, customs or the bank threatens arrest or a
  "frozen account", and demands urgent transfers.
- The loss rarely happens in one payment. It is **many smaller, self-approved transfers to new accounts over days
  or weeks**, each one below any alarm.

Today's banking safeguards check **who** is paying (an OTP proves it is the customer), never **why**. The customer
*is* the one paying, so every check passes. Families usually find out only after the savings are gone, when
recovery is hardest.

### The opportunity
India's banking regulator has proposed (draft directions, November 2026, intended from July 2027) that banks offer
two protections:
1. A **Trusted Person Mechanism.** A person the customer nominates must approve risky transfers, and **no answer
   means the payment is declined**.
2. A **stop switch.** The customer can instantly stop all online payments.

Saavdhan turns those two ideas into a working system. It does it **by voice, in the customer's own language**,
because many seniors do not use apps comfortably, but every one of them can answer a phone call.

---

## 2. The idea in one picture

```
Senior pays ──► Bank asks Saavdhan "is this payment safe?" ──► Saavdhan checks the pattern
                                                                   │
        ┌───────────────────────┬──────────────────────────┬───────┴──────────────────┐
     normal                  unusual                       risky                stop switch on
   (pay now)       (pay, but call the senior:      (HOLD the money and call       (BLOCK)
                    "what is this for?" and          the trusted person:
                    inform the trusted person)       approve / reject / talk)
                                                           │
                                          no answer in time = DECLINE (money stays safe)
```

Saavdhan adds a **second pair of ears** at the exact moment a scam needs the senior to act alone and quickly. It
never replaces the senior's choice with a machine's guess. It brings in a human the senior chose themselves.

---

## 3. Principles everything is built on

1. **Never ask for secrets.** Saavdhan never asks for an OTP, PIN or password. Every call opens with the same
   safety line: *"This is <bank>. We will never ask for your OTP, PIN or password."* A scammer impersonating
   Saavdhan is therefore easy to spot.
2. **The machine never moves money on its own.** Only the trusted person's clear approval releases a held payment,
   and only after Saavdhan has read the amount and payee back and heard a confirmation.
3. **When unsure, protect the money.** Silence, noise, an unclear answer, a dropped call, a server restart: every
   uncertain path ends with the payment *not* moving. No answer means decline.
4. **Understanding is deterministic.** Saavdhan does not "chat". It listens for known words in five languages, so
   the same words always give the same result. That makes behaviour testable, explainable and auditable.
5. **Speak the person's language.** Hindi, Marathi, Tamil, Telugu and English, including the mixed speech people
   actually use ("haan haan, isko roko"; "ग्रुप मध्ये trading tips मिळतात").
6. **Every rule is the bank's setting, not a hard-coded constant.** The regulation is still a draft and banks differ.
7. **Everything is recorded.** Every decision, call and change is written to an audit log that cannot be edited or
   deleted.

---

## 4. How it works – the full journey

### 4.1 Enrolment: choosing a trusted person
1. The bank starts an **enrolment call** to the senior.
2. Saavdhan explains the protection and asks: *"Who do you trust? Please say their name."*
3. It matches the spoken name against the senior's contacts. It tolerates mishearing: "Nena" still finds *Neha*.
   It reads the name back: *"You said Neha. Is that right?"* If not, the senior picks from a keypad list (*"Press 1
   for Neha, 2 for Rahul"*).
4. Saavdhan then **calls the trusted person**, explains the role, and asks for their consent.
5. Only when both have agreed does protection switch on. Both consents are recorded with how they were given (voice
   or keypad).

If the senior does not answer or does not finish, Saavdhan simply tries again the next day.

### 4.2 Watching payments: the risk engine
Every payment the bank is about to make is first sent to Saavdhan. The **risk engine** applies these rules in a fixed
order. The values shown are the defaults, and every one is a bank setting.

| Order | Rule | Result |
|---|---|---|
| 1 | The senior's **stop switch is on** | **BLOCKED**: nothing goes out |
| 2 | The customer is **not enrolled**, or is **under 60** | **LOW**: not protected, payment goes ahead |
| 3 | The amount is **₹50,000 or more**, or payments to **new accounts** in the last **30 days** reach **₹1,00,000** including this one | **HIGH**: hold the money, call the trusted person |
| 4 | **2 or more new accounts** paid in the last **7 days** | **MEDIUM**: pay, but call the senior to check |
| 5 | Anything else | **LOW**: normal payment |

A payee counts as **new** if it was first paid in the last 30 days. The engine explains every decision with numbers,
for example *"Payments to new accounts in the last 30 days add up to ₹1,35,000 (limit ₹1,00,000)"*. Because of
these running totals, **splitting a big transfer into small ones does not slip through**: three payments of ₹45,000
to three new payees in one day come out LOW, MEDIUM, HIGH.

### 4.3 The warning call (MEDIUM)
The payment goes through, and Saavdhan calls the senior:
*"In the last 7 days you sent money to 2 new accounts. What is this money for? Did someone advise you?"*

It accepts any answer and looks for **scam signals**:
- **investment:** trading, tips, group, WhatsApp, Telegram, profit, double, crypto, …
- **impersonation:** police, CBI, arrest, customs, parcel, KYC, refund, court, …

These words are recognised in all five languages. If the answer sounds like a scam, Saavdhan gently warns the senior
(*"groups that promise big profits are very often scams"*). Either way, it sends the trusted person an alert with
the senior's own words, marked **Possible scam** when signals were heard. The family learns early, while there is
still time to talk.

### 4.4 The decision call (HIGH)
The money is **held**, and Saavdhan immediately phones the trusted person. The default response time is 60 seconds:

> *"Neha-ji, Suresh is trying to send ₹2,00,000 to Apex Capital Services. They first paid this account 5 days ago.
> Earlier they said: 'ग्रुप मध्ये trading tips मिळतात'. Say approve, reject, or talk to them."*

| The trusted person says | What happens |
|---|---|
| **"roko" / "venaam" / "vaddu" / "reject"** (or key 2) | Payment **declined** at once. |
| **"baat karao" / "talk to them"** (or key 3) | The **family call**. The hold timer **pauses**, Saavdhan rings the senior and connects the two of them directly. When they hang up the family call, the timer resumes and Saavdhan asks again: approve or reject? |
| **"manjoor" / "approve"** (or key 1) | **Read-back**: *"You said approve. ₹2,00,000 will be sent to Apex Capital Services. To confirm, say 'yes, approve' or press 1 again."* Only a clear confirmation releases the money. |
| nothing, noise, or doesn't answer | The timer runs out → the payment **expires = declined**. |

Saavdhan always leans to safety. If the answer contains approval *and* a negation ("approve pannunga… illa, venaam",
"manjoor nahi"), it is a **rejection**. When yes and no are both heard, **no wins**.

### 4.5 Stop and recover
When a payment is stopped, whether rejected or expired, Saavdhan calls the senior:
*"Your payment of ₹2,00,000 to Apex Capital Services has been stopped. This looks like a common investment scam. To
stop all online payments now, say 'stop all payments' or press 9."*

- If the senior says **"band kara" / "band karo" / "niruthu" / "aapandi" / "stop all payments"**, the **stop switch**
  turns on: no online payment can leave the account until it is turned back on.
- Saavdhan then gives **recovery guidance**: call **1930**, the national cyber-fraud helpline, or report at
  **cybercrime.gov.in**. It reads out the recent payments to new accounts, the ones that may need to be reported.
  The senior can say the trusted person's name to have that list sent to them.

### 4.6 The Stop Line
At any time, for example when a caller is pressuring them right now, the senior can open the **Saavdhan Stop Line**
and say "stop all payments" (or press 9). Payments stop immediately.

### 4.7 Turning payments back on
Only the **trusted person** can turn the stop switch off. The bank requests it, and Saavdhan calls the trusted
person: *"Suresh's online payments are stopped. Do you want to turn them back on?"* A clear yes (or key 1) creates a
one-time approval that is valid for a short time, and only then does the switch turn off. A scammer who has talked
the senior into it cannot undo the protection.

### 4.8 Changing the trusted person
A scammer's classic move is to get the victim to replace the family member who would object. So a change of trusted
person only takes effect after a **24-hour cooling period**, and only once the new person has consented. Until then
the current trusted person stays in charge and is **alerted** that a change was requested.

---

## 5. How Saavdhan understands people

Phone audio is messy. Older voices, background noise, accents and mixed languages are normal. Saavdhan is built for
that.

- **Speech to text.** Each answer is transcribed by a speech-recognition model (Whisper). It returns the words, the
  language, and confidence measures.
- **A quality check on every answer:**
  - **NOISE:** nothing was said, it was too short, it was probably not speech, or it is one of the phrases speech
    models invent on silence ("thank you for watching").
  - **LOW:** words were heard, but with low confidence.
  - **OK:** clear speech.
- **Matching words, not guessing meaning.** The words are normalised, so different spellings and scripts compare
  equal (हाँ = हां, ज़ = ज, "don't" = "dont"). They are then matched against word lists for every language at once:
  native script and common romanised spellings, whole phrases first, then single words, with a one-letter tolerance
  for longer words.
- **Safety rules decide between meanings:** reject beats stop-all beats no beats talk beats approve beats yes.
- **Low confidence is handled by risk.** A low-quality "roko" (stop) is accepted at once, because stopping is always
  safe. A low-quality "approve" or "talk" is **read back** for confirmation, never acted on directly.
- **Fallbacks, in order:**
  1. *"Sorry, I didn't hear that clearly"*
  2. after two failed attempts, the **keypad** (1 / 2 / 3 / 9)
  3. after 15 seconds of silence on the keypad, the **safe default**, which never moves money

  If the speech service itself fails twice, Saavdhan goes straight to the keypad.
- **Language switch.** If someone speaks another supported language twice, Saavdhan asks once *"Shall I speak in
  Tamil?"* and continues in that language.
- **Indian amounts, spoken naturally.** "two lakh rupees", "2 लाख रुपये", shown as **₹2,00,000**.

---

## 6. How a bank plugs it in

Saavdhan sits **beside** the bank's payment system. It does not hold or move money itself; it tells the bank what to
do.

```mermaid
sequenceDiagram
  participant Bank as Bank payment system
  participant S as Saavdhan
  participant TP as Trusted person's phone
  Bank->>S: POST /v1/payments/evaluate (customer, payee, amount)
  S-->>Bank: riskLevel + status (COMPLETED / HELD / BLOCKED) + reasons
  Note over Bank: release money only on COMPLETED or APPROVED
  S->>TP: decision call (if HELD)
  TP-->>S: "roko" / "manjoor"… / no answer
  S-->>Bank: signed webhook: payment.approved / declined / expired
```

- **Authentication** with a per-bank API key, stored only as a hash.
- **Idempotency.** Every request carries a unique key, so a network retry can never create a second payment check.
- **Signed webhooks.** Saavdhan tells the bank about every outcome, signed with HMAC-SHA256 so the bank can verify
  that it really came from Saavdhan. Failed deliveries are retried with back-off.
- **The bank's rules as settings:** limits, time windows, response time, minimum age, cooling hours, languages and
  voice behaviour, all validated and audited.
- **The bank stays the data controller.** Saavdhan stores only what it needs: phone numbers encrypted
  (AES-256-GCM), call **transcripts only** (never recordings), consent records, and an append-only audit trail.

---

## 7. Architecture

```mermaid
flowchart LR
  subgraph Clients
    BANKSYS[Bank's payment system]
    OFF[Officer dashboard &<br/>bank connection console]
    SP[Senior's phone app]
    TPP[Trusted person's phone app]
  end
  subgraph Saavdhan API
    API["Bank API /v1<br/>keys · idempotency · rate limits"]
    RISK["Risk engine<br/>(pure rules)"]
    STATE["Payment state machine<br/>hold · approve · decline · expire"]
    VOICE["Voice service<br/>one dialog per call"]
    JOBS["Background jobs<br/>hold timer · webhooks · sweeps"]
  end
  SPEECH["Speech services<br/>speech-to-text · text-to-speech"]
  DB[(PostgreSQL)]

  BANKSYS --> API --> RISK --> STATE
  STATE -- events --> VOICE
  VOICE <--> SP
  VOICE <--> TPP
  VOICE --> SPEECH
  VOICE -- decide · pause · stop switch --> STATE
  OFF --> API
  STATE --> DB
  JOBS --> DB
  JOBS -- signed webhooks --> BANKSYS
```

**What each part does**
- **Risk engine.** Pure functions with no database or network, so every rule can be tested exactly. Given a payment
  and the customer's recent history, it returns a level and the reasons.
- **Payment state machine.** The only place payments change state (held → approved / declined / expired). Each change
  is written together with its audit record in one database transaction, and it emits an event.
- **Voice service.** Listens for those events and places calls. Every call runs a **dialog session**, a small
  deterministic state machine that, for each step, *says* a line, *listens*, *checks quality*, *resolves the intent*
  and *moves on*. Each call type is a declarative list of steps:
  - enrolment
  - trusted-person consent
  - warning
  - decision
  - stop & recover
  - Stop Line
  - turn back on

  The voice service never bypasses the state machine. Approving a payment goes through exactly the same door as a
  bank officer's API call.
- **Background jobs.** The hold timer (so "no answer" really becomes a decline), webhook delivery with retries, and a
  sweep every minute as a safety net.
- **Phones.** Today they are web apps connected over a WebSocket. Each person opens their own personal link; the
  server pushes "ringing", "say this", "listen"; the phone sends back speech, typed text or key presses. The telephony
  layer is an interface, so a real phone network can replace the web phones without changing the call logic.
- **Speech.** Speech-to-text and text-to-speech are interfaces as well. The real application uses OpenRouter for
  both (`openai/whisper-large-v3` to listen, `heygen/heygen-voice-1-turbo:free` to speak). If the server voice fails,
  the phone reads the line with its own voice, and the text is always on screen.

**Technology:** TypeScript end to end in a pnpm monorepo:
- **API:** Node.js, Fastify, Zod validation, Prisma with PostgreSQL 16, pg-boss jobs.
- **Web:** React, Vite, Tailwind, TanStack Query.
- **Tests:** Vitest and Playwright.

---

## 8. Two ways to run it

| Say this in a terminal | You get |
|---|---|
| **`pnpm simulation run`** | **The simulation.** Everything on one screen: a simulated bank app, simulated phones for the senior and the trusted person, a bank dashboard, seeded customers, ten ready-made scenarios (from the full scam story to a genuine hospital payment) and buttons to fast-forward time. For demos, training and understanding the system. |
| **`pnpm voice wake up`** | **The real application interface.** The officer dashboard, a bank connection console (API key, webhooks, adding customers, live API traffic) and real phone apps: each senior and trusted person opens their own link on their own phone. Real speech recognition and a real voice through OpenRouter (set `OPENROUTER_API_KEY` in `.env`; it will not start without it). Its own empty database, with no demo data and no time travel. |

Both commands prepare the database, start everything and open **http://localhost:5173**. Sign in as
`officer@sahyadri.test` with the password set in `.env` as `OFFICER_PASSPHRASE`. Press Ctrl+C to stop. On the first `voice wake up`, the bank's API key is printed **once**; keep it, or issue a new
one in the bank connection console.

Requirements: Node.js 20+, pnpm 9, PostgreSQL 16 (or Docker, with `docker compose up --build`). Browsers only allow
the microphone on `http://localhost` or over HTTPS, so to use the phone apps on real mobile phones, serve them over
HTTPS.

---

## 9. Where it stands, honestly

**Working today**
- the complete protection logic and bank API
- calls in five languages with every fallback
- the simulation and the real application interface
- 158 automated unit and API tests and 16 browser end-to-end tests covering every promise above

**Still needed before a pilot with real customers**
- **Native-speaker review** of every line and word list in Hindi, Marathi, Tamil and Telugu.
- **Real telephony and a registered official calling number.** Today's phones are web apps.
- **India-hosted speech services.** OpenRouter and HeyGen are outside India, so the real mode is for testing with
  your own voice only.
- A **server-side Indian-language voice.** The default HeyGen voice's support for Indian languages is not documented.
- **Integration with a bank's core system.** A **legal review under India's DPDP Act**, hosting in India, and a
  **security assessment**.
- **Tuning in a pilot.** Too many calls make trusted people stop answering, so warning rates and thresholds must be
  tuned on real data.
- **The final RBI rules,** which may change the settings.

---

## 10. Project map

```
packages/core     the risk engine, payment state machine, clock and domain events (pure logic)
packages/shared   request schemas and plain-English reason texts shared by the API and the web app
packages/voice    word lists and spoken lines (5 languages), understanding, the dialog engine, call flows
apps/api          the Saavdhan server: bank API, voice service, phone connections, jobs, database
apps/web          the web app: simulation screens, officer dashboard, bank console, phone apps
e2e               browser end-to-end tests
scripts           the two start words (simulation run / voice wake up)
```

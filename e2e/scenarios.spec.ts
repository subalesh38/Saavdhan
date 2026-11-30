import { expect, test } from "@playwright/test";
import {
  advanceDays,
  answer,
  expectResult,
  line,
  loadScenario,
  login,
  pay,
  pressKey,
  seniorPhone,
  trustedPhone,
  typeAnswer,
  waitLine,
} from "./helpers";

test.beforeEach(async ({ page }) => {
  await login(page);
});

test("S1 full scam story: enrol, warning with scam signals, family call, roko, band kara, recovery list", async ({ page }) => {
  await loadScenario(page, "S1");
  const senior = seniorPhone(page);
  const trusted = trustedPhone(page);
  await expect(page.getByTestId("trusted-none")).toBeVisible();

  // Enrolment
  await page.getByTestId("enrol-SAH-CUST-0001").click();
  await answer(senior, "senior");
  await waitLine(senior, "SAFETY");
  await waitLine(senior, "ENROL_ASK");
  await typeAnswer(senior, "senior", "Neha");
  await expect(await waitLine(senior, "ENROL_READBACK")).toContainText("Neha");
  await typeAnswer(senior, "senior", "ho");
  await waitLine(senior, "ENROL_DONE_SENIOR");
  await answer(trustedPhone(page), "trusted");
  await waitLine(trusted, "TP_CONSENT");
  await typeAnswer(trusted, "trusted", "haan");
  await waitLine(trusted, "TP_CONSENT_DONE");
  await expect(page.getByTestId("tp-cell-SAH-CUST-0001")).toContainText("Neha Kulkarni");

  // Day 18: ₹40,000 to a new payee → LOW
  await advanceDays(page, 18);
  await pay(page, { name: "Apex Capital Services", ref: "APEX-0098123" }, 40_000);
  await expectResult(page, "COMPLETED", "LOW");

  // Day 20: ₹45,000 to another new payee → MEDIUM → warning call
  await advanceDays(page, 2);
  await pay(page, { name: "Galaxy Trade Hub", ref: "GALAXY-5512" }, 45_000);
  await expectResult(page, "COMPLETED", "MEDIUM");
  await answer(senior, "senior");
  await waitLine(senior, "WARN_ASK");
  await typeAnswer(senior, "senior", "ग्रुप मध्ये trading tips मिळतात");
  await expect(senior.getByTestId("scam-chip")).toHaveCount(3);
  await waitLine(senior, "WARN_SCAM");
  await expect(trusted.getByTestId("possible-scam").first()).toBeVisible({ timeout: 20_000 });

  // Day 23: ₹2,00,000 to Apex → HIGH → Neha decides
  await advanceDays(page, 3);
  await pay(page, "Apex Capital Services", 200_000);
  await expectResult(page, "HELD", "HIGH");
  await answer(trusted, "trusted");
  const ask = await waitLine(trusted, "DECISION_ASK");
  await expect(ask).toContainText("₹2,00,000");
  await expect(trusted.getByTestId("trusted-countdown")).toContainText("Decide within");
  await typeAnswer(trusted, "trusted", "baat karao");
  await waitLine(trusted, "BRIDGE_START");
  await answer(senior, "senior");
  await expect(trusted.getByTestId("trusted-bridge")).toContainText("Family call connected");
  await expect(senior.getByTestId("senior-bridge")).toBeVisible();
  await expect(trusted.getByTestId("trusted-countdown")).toContainText("Timer paused");
  await trusted.getByTestId("trusted-end-bridge").click();
  await waitLine(trusted, "AFTER_BRIDGE");
  await typeAnswer(trusted, "trusted", "roko");
  await waitLine(trusted, "REJECTED_DONE");
  await expectResult(page, "DECLINED");

  // Stop & recover
  await answer(senior, "senior");
  await waitLine(senior, "STOP_INFORM");
  await typeAnswer(senior, "senior", "band kara");
  await waitLine(senior, "STOP_DONE");
  const recover = await waitLine(senior, "RECOVER");
  await expect(recover).toContainText("₹40,000");
  await expect(recover).toContainText("₹45,000");

  // Dashboard
  await expect(page.getByTestId("m-stopped")).toHaveText("₹2,00,000");
  await expect(page.getByTestId("m-warnings")).toHaveText("1");
  await expect(page.getByTestId("customer-row-SAH-CUST-0001")).toContainText("ON");
  await expect(page.getByTestId("audit-table")).toContainText("STOP_SWITCH_ON");
});

test("S2 genuine hospital payment: manjoor → read-back → haan manjoor → APPROVED", async ({ page }) => {
  await loadScenario(page, "S2");
  const trusted = trustedPhone(page);
  await pay(page, { name: "Ruby Hall Clinic", ref: "RUBY-778899" }, 60_000);
  await expectResult(page, "HELD", "HIGH");
  await answer(trusted, "trusted");
  await waitLine(trusted, "DECISION_ASK");
  await typeAnswer(trusted, "trusted", "manjoor");
  await waitLine(trusted, "APPROVE_READBACK");
  await expect(trusted.getByTestId("intent-chip").last()).toHaveText("APPROVE");
  await typeAnswer(trusted, "trusted", "haan manjoor");
  await waitLine(trusted, "APPROVED_DONE");
  await expectResult(page, "APPROVED");
  await expect(page.getByTestId("m-approved")).toHaveText("1");
  await expect(page.getByTestId("audit-table")).toContainText("PAYMENT_APPROVED");
});

test("S3 split payments: three ₹45,000 to new payees → LOW, MEDIUM, HIGH", async ({ page }) => {
  await loadScenario(page, "S3");
  await pay(page, { name: "Payee One", ref: "P1-0001" }, 45_000);
  await expectResult(page, "COMPLETED", "LOW");
  await pay(page, { name: "Payee Two", ref: "P2-0002" }, 45_000);
  await expectResult(page, "COMPLETED", "MEDIUM");
  await pay(page, { name: "Payee Three", ref: "P3-0003" }, 45_000);
  await expectResult(page, "HELD", "HIGH");
  await expect(page.getByTestId("bank-result-reasons")).toContainText("₹1,35,000");
  await expect(page.getByTestId("tx-row")).toHaveCount(3);
});

test("S4 noise twice (toggle + mic) → keypad mode → 2 → DECLINED", async ({ page }) => {
  await loadScenario(page, "S4");
  const trusted = trustedPhone(page);
  await pay(page, { name: "Ruby Hall Clinic", ref: "RUBY-778899" }, 60_000);
  await answer(trusted, "trusted");
  await waitLine(trusted, "DECISION_ASK");
  for (let i = 0; i < 2; i++) {
    await trusted.getByTestId("trusted-noise").check();
    const mic = trusted.getByTestId("trusted-mic");
    await mic.hover();
    await page.mouse.down();
    await page.waitForTimeout(800);
    await page.mouse.up();
    await expect(trusted.getByTestId("note").filter({ hasText: "[noise – asked again]" })).toHaveCount(i + 1, { timeout: 20_000 });
  }
  await expect(trusted.getByTestId("note").filter({ hasText: "[switched to keypad]" })).toBeVisible();
  await expect(trusted.getByTestId("trusted-key-2")).toBeVisible();
  await waitLine(trusted, "DECISION_KEYPAD");
  await trusted.getByTestId("trusted-key-2").click();
  await waitLine(trusted, "REJECTED_DONE");
  await expectResult(page, "DECLINED");
});

test("S5 no answer → hold expires → senior hears the timeout version", async ({ page }) => {
  await loadScenario(page, "S5");
  await pay(page, { name: "Ruby Hall Clinic", ref: "RUBY-778899" }, 60_000);
  await expectResult(page, "HELD");
  await expect(trustedPhone(page).getByTestId("trusted-incoming")).toBeVisible();
  // Nobody answers. Move the bank clock past the hold time.
  await page.getByTestId("clock-hour").click();
  await expectResult(page, "EXPIRED");
  await expect(trustedPhone(page).getByTestId("trusted-incoming")).toHaveCount(0);
  const senior = seniorPhone(page);
  await answer(senior, "senior");
  await expect(await waitLine(senior, "STOP_INFORM_TIMEOUT")).toContainText("Neha");
  await expect(page.getByTestId("m-expired")).toHaveText("1");
});

test("S6 Tamil trusted person: approve pannunga… illa, venaam → REJECT", async ({ page }) => {
  await loadScenario(page, "S6");
  const trusted = trustedPhone(page);
  await pay(page, { name: "Ruby Hall Clinic", ref: "RUBY-778899" }, 60_000);
  await answer(trusted, "trusted");
  await expect(await waitLine(trusted, "DECISION_ASK")).toHaveAttribute("data-lang", "ta-IN");
  await typeAnswer(trusted, "trusted", "approve pannunga… illa, venaam");
  await expect(trusted.getByTestId("intent-chip").last()).toHaveText("REJECT");
  await expect(trusted.getByTestId("lang-chip").last()).toHaveText("ta");
  await waitLine(trusted, "REJECTED_DONE");
  await expectResult(page, "DECLINED");
});

test("S7 Telugu senior warning → scam alert to the trusted person", async ({ page }) => {
  await loadScenario(page, "S7");
  const senior = seniorPhone(page);
  await pay(page, { name: "Payee One", ref: "P1-0001" }, 30_000);
  await pay(page, { name: "Payee Two", ref: "P2-0002" }, 30_000);
  await expectResult(page, "COMPLETED", "MEDIUM");
  await answer(senior, "senior");
  await expect(await waitLine(senior, "WARN_ASK")).toHaveAttribute("data-lang", "te-IN");
  await typeAnswer(senior, "senior", "WhatsApp group lo trading tips vastunnayi");
  await waitLine(senior, "WARN_SCAM");
  const alert = trustedPhone(page).getByTestId("alert-card").filter({ has: page.getByTestId("possible-scam") });
  await expect(alert.first()).toContainText("WhatsApp group lo trading tips vastunnayi");
});

test("S8 Stop Line → BLOCKED → trusted person turns payments on with keypad 1 → COMPLETED", async ({ page }) => {
  await loadScenario(page, "S8");
  const senior = seniorPhone(page);
  const trusted = trustedPhone(page);
  await senior.getByTestId("senior-stop-line").click();
  await waitLine(senior, "STOPLINE_ASK");
  await typeAnswer(senior, "senior", "band karo");
  await waitLine(senior, "STOP_DONE");
  await pay(page, "MSEDCL Electricity", 500);
  await expectResult(page, "BLOCKED", "BLOCKED");
  await page.getByTestId("turnon-SAH-CUST-0001").click();
  await answer(trusted, "trusted");
  await waitLine(trusted, "REACTIVATE_ASK");
  await pressKey(trusted, "trusted", "1");
  await waitLine(trusted, "REACTIVATE_DONE");
  await expect(page.getByTestId("customer-row-SAH-CUST-0001")).not.toContainText("ON");
  await pay(page, "MSEDCL Electricity", 500);
  await expectResult(page, "COMPLETED", "LOW");
});

test("S9 not protected: 45-year-old pays ₹2,00,000 → LOW, not checked", async ({ page }) => {
  await loadScenario(page, "S9");
  await expect(page.getByTestId("bank-customer")).toHaveValue(/.+/);
  await expect(page.getByTestId("bank-customer").locator("option:checked")).toContainText("Arjun Reddy");
  await pay(page, { name: "Car Dealer", ref: "CAR-1001" }, 200_000);
  await expectResult(page, "COMPLETED", "LOW");
  await expect(page.getByTestId("bank-result-reasons")).toContainText("Not protected: customer is 45");
});

test("S10 trusted-person change: Neha stays active until +24 h, then Rahul", async ({ page }) => {
  await loadScenario(page, "S10");
  await page.getByTestId("change-tp-SAH-CUST-0001").click();
  await page.getByTestId("change-tp-contact").selectOption({ label: "Rahul Kulkarni (son)" });
  await page.getByTestId("change-tp-confirm").click();
  await expect(page.getByTestId("customers-msg")).toContainText("24-hour cooling");
  await expect(page.getByTestId("cooling-note")).toContainText("Rahul Kulkarni");
  const trusted = trustedPhone(page);
  await answer(trusted, "trusted");
  await expect(trusted.getByTestId("trusted-name")).toHaveText("Rahul Kulkarni");
  await waitLine(trusted, "TP_CONSENT");
  await pressKey(trusted, "trusted", "1");
  await expect(line(trusted, "TP_CONSENT_DONE")).toBeVisible();
  await expect(page.getByTestId("tp-cell-SAH-CUST-0001")).toContainText("Neha Kulkarni");
  await page.getByTestId("clock-day").click();
  await expect(page.getByTestId("tp-cell-SAH-CUST-0001")).toContainText("Rahul Kulkarni", { timeout: 20_000 });
  await expect(page.getByTestId("audit-table")).toContainText("TRUSTED_PERSON_CHANGE_APPLIED");
});

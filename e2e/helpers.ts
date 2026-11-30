import { expect, type Locator, type Page } from "@playwright/test";

export const OFFICER = { email: "officer@sahyadri.test", passphrase: "e2e-passphrase" };

export async function login(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByTestId("login-email").fill(OFFICER.email);
  await page.getByTestId("login-secret").fill(OFFICER.passphrase);
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("bank-panel")).toBeVisible();
}

/** Load a scenario's start state with the dashboard's demo controls. */
export async function loadScenario(page: Page, id: string): Promise<void> {
  await page.getByTestId("scenario-select").selectOption(id);
  await page.getByTestId("scenario-load").click();
  await expect(page.getByTestId("scenario-msg")).toContainText(`Loaded ${id}`);
}

export const seniorPhone = (page: Page) => page.locator('[data-testid="senior"]:visible');
export const trustedPhone = (page: Page) => page.locator('[data-testid="trusted"]:visible');

/** Pay from the bank simulator. `payee` is an existing payee name, or `{name, ref}` for a new one. */
export async function pay(page: Page, payee: string | { name: string; ref: string }, rupees: number): Promise<void> {
  const bank = page.getByTestId("bank-panel");
  if (typeof payee === "string") {
    const select = bank.getByTestId("bank-payee");
    await expect(select.locator("option", { hasText: payee })).toHaveCount(1);
    const value = await select.locator("option", { hasText: payee }).getAttribute("value");
    await select.selectOption(value!);
  } else {
    await bank.getByTestId("bank-add-payee").click();
    await bank.getByTestId("bank-new-name").fill(payee.name);
    await bank.getByTestId("bank-new-ref").fill(payee.ref);
  }
  await bank.getByTestId("bank-amount").fill(String(rupees));
  await bank.getByTestId("bank-send").click();
  await expect(bank.getByTestId("bank-result")).toBeVisible();
}

export async function expectResult(page: Page, status: string, risk?: string): Promise<void> {
  const bank = page.getByTestId("bank-panel");
  await expect(bank.getByTestId("bank-result-status")).toHaveText(status, { timeout: 20_000 });
  if (risk) await expect(bank.getByTestId("bank-result-risk")).toHaveText(risk);
}

/** Wait for the phone to ring and answer it. */
export async function answer(phone: Locator, prefix: "senior" | "trusted"): Promise<void> {
  await expect(phone.getByTestId(`${prefix}-incoming`)).toBeVisible({ timeout: 30_000 });
  await expect(phone.getByTestId(`${prefix}-caller-id`)).toHaveText("Sahyadri Bank (Official) 1600-000-111");
  await phone.getByTestId(`${prefix}-answer`).click();
  await expect(phone.getByTestId(`${prefix}-transcript`)).toBeVisible();
}

/** A spoken line on the phone, by its line key (e.g. DECISION_ASK). */
export const line = (phone: Locator, key: string) => phone.locator(`[data-testid="say"][data-key="${key}"]`).last();

export async function waitLine(phone: Locator, key: string): Promise<Locator> {
  const l = line(phone, key);
  await expect(l).toBeVisible({ timeout: 20_000 });
  return l;
}

/** Use the "Type instead" box. */
export async function typeAnswer(phone: Locator, prefix: "senior" | "trusted", text: string): Promise<void> {
  await expect(phone.getByTestId(`${prefix}-type-input`)).toBeEnabled();
  await phone.getByTestId(`${prefix}-type-input`).fill(text);
  await phone.getByTestId(`${prefix}-type-send`).click();
  await expect(phone.getByTestId(`${prefix}-type-input`)).toHaveValue("");
}

export async function pressKey(phone: Locator, prefix: "senior" | "trusted", digit: string): Promise<void> {
  const key = phone.getByTestId(`${prefix}-key-${digit}`);
  if (!(await key.isVisible())) await phone.getByTestId(`${prefix}-keypad-toggle`).click();
  await key.click();
}

export async function advanceDays(page: Page, days: number): Promise<void> {
  for (let i = 0; i < days; i++) {
    await page.getByTestId("clock-day").click();
    await expect(page.getByTestId("clock-day")).toBeEnabled();
  }
}

export async function openDashboardTab(page: Page): Promise<void> {
  if (await page.getByTestId("tab-dashboard").isVisible()) await page.getByTestId("tab-dashboard").click();
}

import { expect, test } from "@playwright/test";
import { answer, expectResult, loadScenario, login, pay, pressKey, trustedPhone, typeAnswer, waitLine } from "./helpers";

test("390 px wide: tabs instead of panels, red dot when a phone rings", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await expect(page.getByTestId("tab-bank")).toBeVisible();
  await page.getByTestId("tab-dashboard").click();
  await loadScenario(page, "S2");
  await page.getByTestId("tab-bank").click();
  await expect(page.getByTestId("panel-senior")).toBeHidden();
  await expect(page.getByTestId("panel-dashboard")).toBeHidden();
  await pay(page, { name: "Ruby Hall Clinic", ref: "RUBY-778899" }, 60_000);
  await expect(page.getByTestId("tab-trusted-ringing")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("tab-trusted").click();
  await expect(page.getByTestId("panel-bank")).toBeHidden();
  const trusted = trustedPhone(page);
  await answer(trusted, "trusted");
  await expect(page.getByTestId("tab-trusted-ringing")).toHaveCount(0);
  // Touch targets are at least 44 px.
  const box = await trusted.getByTestId("trusted-type-send").boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await typeAnswer(trusted, "trusted", "roko");
  await waitLine(trusted, "REJECTED_DONE");
});

test("microphone denied: friendly message, keypad still works", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: () => Promise.reject(Object.assign(new Error("denied"), { name: "NotAllowedError" })) },
    });
  });
  await login(page);
  await loadScenario(page, "S2");
  await pay(page, { name: "Ruby Hall Clinic", ref: "RUBY-778899" }, 60_000);
  const trusted = trustedPhone(page);
  await answer(trusted, "trusted");
  await waitLine(trusted, "DECISION_ASK");
  await trusted.getByTestId("trusted-mic").hover();
  await page.mouse.down();
  await page.mouse.up();
  await expect(trusted.getByTestId("trusted-mic-error")).toContainText("Microphone is blocked");
  await pressKey(trusted, "trusted", "2");
  await waitLine(trusted, "REJECTED_DONE");
  await expectResult(page, "DECLINED");
});

test("WebSocket reconnects after a server restart and the call view resumes", async ({ page, request }) => {
  await login(page);
  await loadScenario(page, "S2");
  await pay(page, { name: "Ruby Hall Clinic", ref: "RUBY-778899" }, 60_000);
  const trusted = trustedPhone(page);
  await answer(trusted, "trusted");
  await waitLine(trusted, "DECISION_ASK");
  await typeAnswer(trusted, "trusted", "manjoor");
  await waitLine(trusted, "APPROVE_READBACK");

  const restart = request.post("http://127.0.0.1:3199/restart", { timeout: 90_000 });
  await expect(trusted.getByTestId("trusted-reconnecting")).toBeVisible({ timeout: 20_000 });
  expect((await restart).ok()).toBe(true);

  await expect(trusted.getByTestId("trusted-reconnecting")).toBeHidden({ timeout: 30_000 });
  await expect(trusted.getByTestId("trusted-call-ended")).toContainText("server restarted", { timeout: 20_000 });
  // The transcript is still there after the reconnect (reloaded from the server).
  await expect(trusted.locator('[data-testid="say"][data-key="APPROVE_READBACK"]')).toBeVisible();
  // Money never moved: the payment is still held and will expire (= decline).
  await expectResult(page, "HELD");
});

test("personal phone link opens the real phone app without an officer sign-in", async ({ page, browser }) => {
  await login(page);
  await loadScenario(page, "S2");
  const link = await page.evaluate(async () => {
    const t = sessionStorage.getItem("saavdhan.session");
    const c = await (await fetch("/v1/customers", { headers: { authorization: `Bearer ${t}` } })).json();
    const tp = c.customers[0].trustedPerson;
    const tok = await (await fetch(`/v1/phones/trusted/${tp.id}/token`, { headers: { authorization: `Bearer ${t}` } })).json();
    return `/#/phone/trusted/${tp.id}?t=${encodeURIComponent(tok.token)}`;
  });
  // A separate browser context = a different device with no officer session.
  const device = await browser.newContext({ permissions: ["microphone"] });
  const phonePage = await device.newPage();
  await phonePage.goto(link);
  const phone = phonePage.locator('[data-testid="trusted"]');
  await expect(phone.getByTestId("trusted-name")).toHaveText("Neha Kulkarni");
  await expect(phone.getByTestId("trusted-alerts")).toBeVisible();

  await pay(page, { name: "Ruby Hall Clinic", ref: "RUBY-778899" }, 60_000);
  await answer(phone, "trusted");
  await waitLine(phone, "DECISION_ASK");
  await typeAnswer(phone, "trusted", "roko");
  await waitLine(phone, "REJECTED_DONE");
  await expectResult(page, "DECLINED");

  // A forged link is refused.
  const bad = await device.newPage();
  await bad.goto(link.replace(/t=[^&]+/, "t=forged"));
  await expect(bad.getByTestId("device-link-invalid")).toContainText("not valid");
  await device.close();
});

test("officer sign-in rejects a wrong password", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("login-secret").fill("wrong");
  await page.getByTestId("login-submit").click();
  await expect(page.getByRole("alert")).toContainText("E-mail or passphrase is wrong");
});

test("settings form validates ranges before saving", async ({ page }) => {
  await login(page);
  await page.getByTestId("bank-settings").locator("summary").click();
  await page.getByTestId("setting-tpResponseSeconds").fill("10");
  await page.getByTestId("bank-settings-save").click();
  await expect(page.getByTestId("bank-settings-msg")).toContainText("tpResponseSeconds");
  await page.getByTestId("setting-tpResponseSeconds").fill("90");
  await page.getByTestId("bank-settings-save").click();
  await expect(page.getByTestId("bank-settings-msg")).toHaveText("Saved.");
});

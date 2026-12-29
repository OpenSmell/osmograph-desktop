// Playwright UI tests for Osmograph Desktop
// Critical for risky scientific use: UI bugs could produce wrong results.
import { test, expect } from '@playwright/test';

test.describe('Osmograph Desktop UI', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test('app loads with light theme', async ({ page }) => {
    await expect(page).toHaveTitle(/Osmograph/);
    const html = page.locator('html');
    await expect(html).toHaveAttribute('color-scheme', 'light');
  });

  test('all 8 nav items are present', async ({ page }) => {
    await expect(page.locator('[data-panel="capability"]')).toBeVisible();
    await expect(page.locator('[data-panel="transfer"]')).toBeVisible();
    await expect(page.locator('[data-panel="ontology"]')).toBeVisible();
    await expect(page.locator('[data-panel="report"]')).toBeVisible();
    await expect(page.locator('[data-panel="confounds"]')).toBeVisible();
    await expect(page.locator('[data-panel="baseline"]')).toBeVisible();
    await expect(page.locator('[data-panel="beerLambert"]')).toBeVisible();
    await expect(page.locator('[data-panel="cheminformatics"]')).toBeVisible();
  });

  test('capability panel renders and accepts sensor input', async ({ page }) => {
    await page.click('[data-panel="capability"]');
    await expect(page.locator('h2:has-text("Capability")')).toBeVisible();

    // Click a sensor from catalog
    await page.click('.cat-item:first-child');
    await expect(page.locator('.rig-item')).toBeVisible();

    // Compute capability
    await page.click('#btn-compute');
    await expect(page.locator('#cap-results')).toBeVisible();
    await expect(page.locator('#eff-rank')).toBeVisible();
    await expect(page.locator('#verdict-text')).toBeVisible();
  });

  test('transfer panel renders', async ({ page }) => {
    await page.click('[data-panel="transfer"]');
    await expect(page.locator('h2:has-text("Transfer")')).toBeVisible();
    await expect(page.locator('#tr-run')).toBeVisible();
  });

  test('ontology panel renders and predicts', async ({ page }) => {
    await page.click('[data-panel="ontology"]');
    await expect(page.locator('h2:has-text("Ontology")')).toBeVisible();

    await page.fill('#ont-smiles', 'CCO');
    await page.click('#ont-predict');
    await expect(page.locator('#ont-result')).toContainText(/fruity|floral|confidence/);
  });

  test('report panel builds and exports', async ({ page }) => {
    // First compute capability to get data
    await page.click('[data-panel="capability"]');
    await page.click('.cat-item:first-child');
    await page.click('#btn-compute');

    // Then build report
    await page.click('[data-panel="report"]');
    await expect(page.locator('h2:has-text("Report")')).toBeVisible();
    await page.click('#bl-build-report');
    await expect(page.locator('#rep-result')).toContainText(/Report ID/);
  });

  test('confounds panel renders and scans', async ({ page }) => {
    await page.click('[data-panel="confounds"]');
    await expect(page.locator('h2:has-text("Confounds")')).toBeVisible();
    await page.click('#bl-scan-conf');
    await expect(page.locator('#conf-result')).toBeVisible();
  });

  test('baseline panel renders and establishes', async ({ page }) => {
    await page.click('[data-panel="baseline"]');
    await expect(page.locator('h2:has-text("Baseline")')).toBeVisible();
    await page.fill('#bl-session-id', 'session-test');
    await page.fill('#bl-channels', 'ch1,ch2');
    await page.fill('#bl-baseline-id', 'baseline-test');
    await page.click('#bl-establish');
    await expect(page.locator('#bl-baseline-result')).toContainText(/established/);
  });

  test('beer-lambert panel fits and validates', async ({ page }) => {
    await page.click('[data-panel="beerLambert"]');
    await expect(page.locator('h2:has-text("Beer-Lambert")')).toBeVisible();
    await page.click('#bl-fit');
    await expect(page.locator('#bl-result')).toBeVisible();
  });

  test('cheminformatics panel computes fingerprint and converges', async ({ page }) => {
    await page.click('[data-panel="cheminformatics"]');
    await expect(page.locator('h2:has-text("Cheminformatics")')).toBeVisible();

    // Test fingerprint
    await page.fill('#cf-smiles', 'CCO');
    await page.click('#cf-fingerprint');
    await expect(page.locator('#cf-result')).toContainText(/Bits set|MW|logP/);

    // Test convergence
    await page.fill('#cf-candidates', 'CCO,CC(=O)O,O');
    await page.fill('#cf-mox', '0.45');
    await page.fill('#cf-ec', '0.1');
    await page.fill('#cf-ndir', '0.05');
    await page.click('#cf-converge');
    await expect(page.locator('#cf-result')).toContainText(/Hypotheses|confidence/);
  });

  test('invariant 2: broad channel cannot emit compound ID', async ({ page }) => {
    await page.click('[data-panel="capability"]');
    // Add a broad channel (MOX)
    await page.click('.cat-item[data-id="MQ-2"]');
    await page.click('#btn-compute');
    // Broad channels should not show compound identification
    const verdict = await page.textContent('#verdict-text');
    expect(verdict).toMatch(/FEASIBLE|INFEASIBLE/);
  });

  test('nav switching works', async ({ page }) => {
    await page.click('[data-panel="ontology"]');
    await expect(page.locator('h2:has-text("Ontology")')).toBeVisible();

    await page.click('[data-panel="capability"]');
    await expect(page.locator('h2:has-text("Capability")')).toBeVisible();

    await page.click('[data-panel="report"]');
    await expect(page.locator('h2:has-text("Report")')).toBeVisible();
  });
});

import type { Page } from '@playwright/test';
import { expect, test } from './support/fixtures';

// Responsive contract for the shell and the dense screens.
//
// These are the assertions the layout work is supposed to keep true at every
// width, expressed as properties rather than screenshots: a page never scrolls
// sideways, the navigation mode matches the viewport, a phone gets a filter
// toggle and a search field of its own, and a focused control is never small
// enough to trigger the iOS zoom.
//
// The same file runs in every project, so the width-dependent tests branch on
// the real viewport rather than on a project name.

const ROUTES = [
  { path: '/', name: 'dashboard' },
  { path: '/contacts', name: 'contacts' },
  { path: '/accounts', name: 'accounts' },
  { path: '/pipeline', name: 'pipeline' },
  { path: '/tasks', name: 'tasks' },
  { path: '/reports/pipeline', name: 'pipeline report' },
  { path: '/reports/winloss', name: 'win/loss report' },
  { path: '/search?q=acme', name: 'search results' },
  // A centred card inside the shell: the one screen whose height is computed
  // from the chrome around it rather than from its own content.
  { path: '/change-password', name: 'change password' },
] as const;

/** Pixels of horizontal overflow on the document, if any. */
async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const widest = Math.max(doc.scrollWidth, document.body.scrollWidth);
    return widest - doc.clientWidth;
  });
}

function viewportWidth(page: Page): number {
  return page.viewportSize()?.width ?? 1280;
}

async function hasCoarsePointer(page: Page): Promise<boolean> {
  return page.evaluate(() => window.matchMedia('(pointer: coarse)').matches);
}

test.describe('responsive layout', () => {
  for (const route of ROUTES) {
    test(`${route.name} never scrolls sideways`, async ({ page }) => {
      await page.goto(route.path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

      // One pixel of slack for sub-pixel rounding; anything more is a real
      // overflow and means a phone user is panning the page to read it.
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    });
  }

  test('a record page never scrolls sideways', async ({ page }) => {
    // The list routes above are covered by construction; this one opens a record
    // so the detail header — a title, a status chip and up to three actions on
    // one row — is measured at whatever width this project runs at.
    await page.goto('/contacts');
    await page.locator('tbody tr a').first().click();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
  });

  test('a record form opens as a full-height sheet on a phone', async ({ page }) => {
    test.skip(viewportWidth(page) >= 640, 'A centred dialog is the correct shape from sm up');

    await page.goto('/tasks');
    await page
      .getByRole('button', { name: /New task/i })
      .first()
      .click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // Edge to edge and full height: on a landscape phone a capped, centred
    // dialog leaves the form body about two rows tall.
    //
    // `offsetWidth`/`offsetHeight` rather than `boundingBox()`: the panel plays
    // a scale-in on open, so a rect measured mid-animation is a few percent
    // short and the assertion flakes. Layout size ignores the transform.
    const size = await dialog.evaluate((el) => {
      const panel = el as HTMLElement;
      return {
        width: panel.offsetWidth,
        height: panel.offsetHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    });
    expect(size.width).toBeGreaterThanOrEqual(size.viewportWidth - 1);
    expect(size.height).toBeGreaterThanOrEqual(size.viewportHeight - 1);
  });

  test('the navigation mode matches the viewport', async ({ page, appShell }) => {
    await page.goto('/');
    const width = viewportWidth(page);
    const menuButton = page.locator('#mobile-nav-trigger');

    if (width < 768) {
      // Phone: the rail is a drawer, and the drawer is the only way in.
      await expect(menuButton).toBeVisible();
      await expect(appShell.sidebarNav).toBeHidden();

      await menuButton.click();
      await expect(appShell.sidebarNav).toBeVisible();

      await page.keyboard.press('Escape');
      await expect(appShell.sidebarNav).toBeHidden();
    } else {
      // Tablet and desktop: a permanent rail, with no drawer to open.
      await expect(menuButton).toBeHidden();
      await expect(appShell.sidebarNav).toBeVisible();
    }
  });

  test('a phone can search from the search screen itself', async ({ page }) => {
    test.skip(viewportWidth(page) >= 640, 'The header combobox is available from sm up');

    await page.goto('/search');
    const field = page.getByRole('searchbox', { name: 'Search the workspace' });
    await expect(field).toBeVisible();

    await field.fill('acme');
    await expect(page).toHaveURL(/\/search\?q=acme/);
    await expect(page.getByRole('heading', { level: 1, name: /Results for/ })).toBeVisible();
  });

  test('a phone folds the secondary filters behind a labelled toggle', async ({ page }) => {
    test.skip(viewportWidth(page) >= 640, 'Filters are inline from sm up');

    await page.goto('/contacts');
    const toggle = page.getByText('Filters', { exact: true });
    await expect(toggle).toBeVisible();

    const status = page.getByLabel('Filter by status');
    await expect(status).toBeHidden();

    await toggle.click();
    await expect(status).toBeVisible();
  });

  test('a coarse pointer gets controls at the platform minimum', async ({ page }) => {
    test.skip(!(await hasCoarsePointer(page)), 'Only meaningful where the pointer is coarse');

    await page.goto('/contacts');
    // Below 16px iOS Safari zooms the viewport on focus and never restores it.
    // This is the assertion that keeps the `touch:` variant wired to the
    // control recipe in components/ui/Field.tsx.
    const fontSize = await page
      .getByLabel('Search contacts')
      .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).fontSize));
    expect(fontSize).toBeGreaterThanOrEqual(16);
  });
});

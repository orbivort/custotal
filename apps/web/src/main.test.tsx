// Bootstrap tests for main.tsx.
//
// main.tsx runs `void bootstrap()` at import time, so each test re-imports the
// module after resetting the registry, with a fresh #root mount point in the
// document body. App and the MSW module are replaced with probes so tests can
// observe the render and the mock-API gate without a browser or a service
// worker. The DEV/MODE stubs pin what a Vite build would statically replace;
// the mocked ./config/env controls what the gate reads at runtime.
import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  startMockApi: vi.fn(),
  env: {
    isDev: true,
    isDemoBuild: false,
    mocksEnabled: false,
    apiBaseUrl: '',
    defaultCurrency: 'USD',
    defaultCurrencySymbol: '$',
  },
}));

vi.mock('./App', () => ({ default: () => <div>app shell probe</div> }));
vi.mock('./mocks/browser', () => ({ startMockApi: h.startMockApi }));
vi.mock('./config/env', () => ({ env: h.env }));

/** Pin both halves of the boot gate: the build-time literals and the env. */
function givenBuild(dev: boolean, mode: string, mocksEnabled: boolean) {
  vi.stubEnv('DEV', dev);
  vi.stubEnv('MODE', mode);
  h.env.isDev = dev;
  h.env.isDemoBuild = mode === 'demo';
  h.env.mocksEnabled = mocksEnabled;
}

async function boot() {
  document.body.innerHTML = '<div id="root"></div>';
  await import('./main');
}

beforeEach(() => {
  h.startMockApi.mockReset();
  // createRoot().render is not wrapped in act(); declare the environment so
  // React does not emit act-configuration noise for the bootstrap render.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.restoreAllMocks();
});

describe('main bootstrap', () => {
  it('renders the app shell into #root without mocks', async () => {
    givenBuild(true, 'test', false);

    await boot();

    expect(await screen.findByText('app shell probe')).toBeInTheDocument();
    expect(h.startMockApi).not.toHaveBeenCalled();
  });

  it('boots the mock API in development when the flag is on', async () => {
    givenBuild(true, 'test', true);

    await boot();

    await waitFor(() => expect(h.startMockApi).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('app shell probe')).toBeInTheDocument();
  });

  it('never boots the mock API in a production build, even with the flag on', async () => {
    givenBuild(false, 'production', true);

    await boot();

    expect(await screen.findByText('app shell probe')).toBeInTheDocument();
    expect(h.startMockApi).not.toHaveBeenCalled();
  });

  it('boots the mock API for the backend-less demo build', async () => {
    givenBuild(false, 'demo', true);

    await boot();

    await waitFor(() => expect(h.startMockApi).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('app shell probe')).toBeInTheDocument();
  });

  it('still renders when the mock API fails to start', async () => {
    givenBuild(true, 'test', true);
    h.startMockApi.mockRejectedValueOnce(new Error('sw registration failed'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await boot();

    expect(await screen.findByText('app shell probe')).toBeInTheDocument();
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('[mocks]'),
      expect.any(Error),
    );
  });
});

describe('main theme-color sync', () => {
  beforeEach(() => {
    document.head.innerHTML = '<meta name="theme-color" content="#000000" />';
  });

  it('overwrites the meta from the --color-forest token', async () => {
    givenBuild(true, 'test', false);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      getPropertyValue: () => '#123456',
    } as unknown as CSSStyleDeclaration);

    await boot();

    expect(await screen.findByText('app shell probe')).toBeInTheDocument();
    const meta = document.querySelector('meta[name="theme-color"]');
    expect(meta).toHaveAttribute('content', '#123456');
  });

  it('leaves the meta alone when the token resolves to nothing', async () => {
    givenBuild(true, 'test', false);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      getPropertyValue: () => '',
    } as unknown as CSSStyleDeclaration);

    await boot();

    expect(await screen.findByText('app shell probe')).toBeInTheDocument();
    const meta = document.querySelector('meta[name="theme-color"]');
    expect(meta).toHaveAttribute('content', '#000000');
  });
});

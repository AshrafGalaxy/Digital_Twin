import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { LandingPageView } from './LandingPageView';

describe('LandingPageView mobile responsiveness and dark asset showcase', () => {
  beforeEach(() => {
    class MockIntersectionObserver {
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
  });

  it('avoids duplicate Officer Sign In and Contact Us items in the mobile dropdown menu', () => {
    const onLaunchConsole = vi.fn();
    const onNavigateProvisioning = vi.fn();

    render(
      <LandingPageView
        onLaunchConsole={onLaunchConsole}
        onNavigateProvisioning={onNavigateProvisioning}
      />
    );

    const toggle = screen.getByRole('button', { name: /Toggle navigation menu/i });
    fireEvent.click(toggle);

    const mobileMenu = document.querySelector('.landing-mobile-menu');
    expect(mobileMenu).not.toBeNull();
    expect(mobileMenu?.textContent).not.toContain('Officer Sign In');
    expect(mobileMenu?.textContent).not.toContain('Contact Us');
  });

  it('renders INT-01, TRN-01, SEG-01, BLD-01 showcase selector cards and switches active tab', () => {
    render(<LandingPageView onLaunchConsole={vi.fn()} />);

    const tablist = screen.getByRole('tablist', { name: /Infrastructure Assets/i });
    const scoped = within(tablist);

    const trnTab = scoped.getByRole('tab', { name: /TRN-01/i });
    expect(scoped.getByRole('tab', { name: /INT-01/i })).toHaveAttribute('aria-selected', 'true');
    expect(trnTab).toBeInTheDocument();
    expect(scoped.getByRole('tab', { name: /SEG-01/i })).toBeInTheDocument();
    expect(scoped.getByRole('tab', { name: /BLD-01/i })).toBeInTheDocument();

    fireEvent.click(trnTab);
    expect(trnTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/TWIN ENTITY: TRN-01/i)).toBeInTheDocument();
  });

  it('consolidates section links into a single Features dropdown menu that scrolls and dismisses on Escape', () => {
    const scrollIntoViewMock = vi.fn();
    const targetEl = document.createElement('section');
    targetEl.id = 'governance';
    targetEl.scrollIntoView = scrollIntoViewMock;
    document.body.appendChild(targetEl);

    render(<LandingPageView onLaunchConsole={vi.fn()} />);

    const nav = screen.getByRole('navigation', { name: /Main Navigation/i });
    const featuresBtn = within(nav).getByRole('button', { name: /Features/i });
    expect(featuresBtn).toHaveAttribute('aria-expanded', 'false');
    expect(within(nav).queryByRole('menuitem', { name: /Governance Protocol/i })).not.toBeInTheDocument();

    fireEvent.click(featuresBtn);
    expect(featuresBtn).toHaveAttribute('aria-expanded', 'true');

    const menu = screen.getByRole('menu', { name: /Platform Features Navigation/i });
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(8);
    expect(within(menu).getByText('Architecture & Analytics')).toBeInTheDocument();
    expect(within(menu).getByText('Trust & Operations')).toBeInTheDocument();

    fireEvent.click(within(menu).getByRole('menuitem', { name: /Governance Protocol/i }));
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth' });
    expect(screen.queryByRole('menu', { name: /Platform Features Navigation/i })).not.toBeInTheDocument();

    fireEvent.click(featuresBtn);
    expect(screen.getByRole('menu', { name: /Platform Features Navigation/i })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: /Platform Features Navigation/i })).not.toBeInTheDocument();

    targetEl.remove();
  });
});

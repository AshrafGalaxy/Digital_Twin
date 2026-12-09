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

  it('renders separate Features dropdown, Who Its For, FAQ nav links and scrolls without transform glitch', () => {
    const scrollIntoViewMock = vi.fn();
    const govEl = document.createElement('section');
    govEl.id = 'governance';
    govEl.scrollIntoView = scrollIntoViewMock;
    const faqEl = document.createElement('section');
    faqEl.id = 'faq';
    faqEl.scrollIntoView = scrollIntoViewMock;
    document.body.appendChild(govEl);
    document.body.appendChild(faqEl);

    render(<LandingPageView onLaunchConsole={vi.fn()} />);

    const nav = screen.getByRole('navigation', { name: /Main Navigation/i });
    const featuresBtn = within(nav).getByRole('button', { name: /Features/i });
    const whoBtn = within(nav).getByRole('button', { name: /Who It's For/i });
    const faqBtn = within(nav).getByRole('button', { name: /FAQ/i });

    expect(whoBtn).toBeInTheDocument();
    expect(faqBtn).toBeInTheDocument();
    expect(featuresBtn).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(featuresBtn);
    expect(featuresBtn).toHaveAttribute('aria-expanded', 'true');

    const menu = screen.getByRole('menu', { name: /Platform Features Navigation/i });
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(6);
    expect(within(menu).getByText('Architecture & Capabilities')).toBeInTheDocument();
    expect(within(menu).getByText('Assurance & Governance')).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: /FAQ/i })).not.toBeInTheDocument();

    fireEvent.click(within(menu).getByRole('menuitem', { name: /Governance Protocol/i }));
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth' });
    expect(screen.queryByRole('menu', { name: /Platform Features Navigation/i })).not.toBeInTheDocument();

    fireEvent.click(faqBtn);
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(2);

    fireEvent.click(featuresBtn);
    expect(screen.getByRole('menu', { name: /Platform Features Navigation/i })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: /Platform Features Navigation/i })).not.toBeInTheDocument();

    expect(screen.getByText('Who this platform is built for')).toBeInTheDocument();
    expect(screen.getByText('Traffic Systems Engineers')).toBeInTheDocument();
    expect(screen.getByText('Energy & Microgrid Managers')).toBeInTheDocument();

    govEl.remove();
    faqEl.remove();
  });
});

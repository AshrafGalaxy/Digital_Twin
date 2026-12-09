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

  it('renders 3 categorized navbar dropdowns, glides highlight, places Who Its For directly above FAQ, and scrolls smoothly', () => {
    const scrollIntoViewMock = vi.fn();
    const govEl = document.createElement('section');
    govEl.id = 'governance';
    govEl.scrollIntoView = scrollIntoViewMock;
    const pillarsEl = document.createElement('section');
    pillarsEl.id = 'pillars';
    pillarsEl.scrollIntoView = scrollIntoViewMock;
    const faqEl = document.createElement('section');
    faqEl.id = 'faq';
    faqEl.scrollIntoView = scrollIntoViewMock;
    document.body.appendChild(govEl);
    document.body.appendChild(pillarsEl);
    document.body.appendChild(faqEl);

    render(<LandingPageView onLaunchConsole={vi.fn()} />);

    const nav = screen.getByRole('navigation', { name: /Main Navigation/i });
    const analyticsBtn = within(nav).getByRole('button', { name: /Analytics/i });
    const operationsBtn = within(nav).getByRole('button', { name: /Operations/i });
    const trustBtn = within(nav).getByRole('button', { name: /Trust/i });
    const whoBtn = within(nav).getByRole('button', { name: /Who It's For/i });
    const faqBtn = within(nav).getByRole('button', { name: /FAQ/i });

    expect(analyticsBtn).toHaveAttribute('aria-expanded', 'false');
    expect(operationsBtn).toHaveAttribute('aria-expanded', 'false');
    expect(trustBtn).toHaveAttribute('aria-expanded', 'false');
    expect(whoBtn).toBeInTheDocument();
    expect(faqBtn).toBeInTheDocument();

    fireEvent.click(analyticsBtn);
    expect(analyticsBtn).toHaveAttribute('aria-expanded', 'true');
    const analyticsMenu = screen.getByRole('menu', { name: /Analytics Navigation/i });
    expect(within(analyticsMenu).getAllByRole('menuitem')).toHaveLength(3);

    fireEvent.click(within(analyticsMenu).getByRole('menuitem', { name: /Telemetry Pillars/i }));
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth' });
    expect(screen.queryByRole('menu', { name: /Analytics Navigation/i })).not.toBeInTheDocument();

    fireEvent.click(trustBtn);
    const trustMenu = screen.getByRole('menu', { name: /Trust Navigation/i });
    expect(within(trustMenu).getAllByRole('menuitem')).toHaveLength(2);
    expect(within(trustMenu).getByRole('menuitem', { name: /Governance Protocol/i })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: /Trust Navigation/i })).not.toBeInTheDocument();

    fireEvent.click(faqBtn);
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(2);

    // Verify Who It's For renders uniform cards and sits immediately before #faq in DOM order
    const whoSection = document.getElementById('who-its-for');
    const renderedFaq = Array.from(document.querySelectorAll('section#faq')).pop();
    expect(whoSection).not.toBeNull();
    expect(whoSection?.nextElementSibling).toBe(renderedFaq);
    expect(within(whoSection!).getByText('Traffic Systems Engineers')).toBeInTheDocument();
    expect(within(whoSection!).getByText('Microgrid & Energy Desk')).toBeInTheDocument();
    expect(within(whoSection!).getByText('Regional Transit Planners')).toBeInTheDocument();
    expect(within(whoSection!).getByText('Governance Auditors')).toBeInTheDocument();

    govEl.remove();
    pillarsEl.remove();
    faqEl.remove();
  });
});

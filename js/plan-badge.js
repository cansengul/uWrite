(() => {
  const VALID_TIERS = new Set(['free', 'plus', 'pro']);

  class BrandLogo extends HTMLElement {
    static get observedAttributes() {
      return ['tier'];
    }

    get tier() {
      return this.getAttribute('tier') || 'free';
    }

    set tier(value) {
      this.setAttribute('tier', value);
    }

    attributeChangedCallback() {
      const tier = VALID_TIERS.has(this.tier) ? this.tier : 'free';
      this.dataset.planTier = tier;
    }

    connectedCallback() {
      const tier = VALID_TIERS.has(this.tier) ? this.tier : 'free';
      this.dataset.planTier = tier;
    }
  }

  class PlanBadge extends HTMLElement {
    static get observedAttributes() {
      return ['tier'];
    }

    get tier() {
      return this.getAttribute('tier') || 'free';
    }

    set tier(value) {
      this.setAttribute('tier', value);
    }

    attributeChangedCallback() {
      this.render();
    }

    connectedCallback() {
      this.render();
    }

    render() {
      const tier = this.tier.toLowerCase();
      const visibleTier = VALID_TIERS.has(tier) ? tier : 'free';

      this.hidden = visibleTier === 'free';
      this.dataset.planTier = visibleTier;

      if (visibleTier === 'free') {
        this.replaceChildren();
        this.removeAttribute('role');
        this.removeAttribute('aria-label');
        this.removeAttribute('title');
        return;
      }

      const label = document.createElement('span');
      label.className = 'plan-badge-label';
      label.textContent = visibleTier.toUpperCase();

      this.replaceChildren(label);
      this.setAttribute('role', 'img');
      this.setAttribute('aria-label', `uWrite ${visibleTier === 'pro' ? 'Pro' : 'Plus'}`);
      this.title = `uWrite ${visibleTier === 'pro' ? 'Pro' : 'Plus'}`;
    }
  }

  if (!customElements.get('brand-logo')) {
    customElements.define('brand-logo', BrandLogo);
  }
  if (!customElements.get('plan-badge')) {
    customElements.define('plan-badge', PlanBadge);
  }

  window.setHeaderPlanTier = (tier, uid) => {
    const badge = document.getElementById('header-plan-badge');
    const brand = document.getElementById('header-brand');
    const normalizedTier = VALID_TIERS.has(tier) ? tier : 'free';

    if (brand) {
      brand.tier = normalizedTier;
      brand.dataset.planTier = normalizedTier;
    }
    if (!badge) return;

    badge.tier = normalizedTier;
    badge.dataset.planUid = uid || '';
  };
})();

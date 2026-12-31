import { hideEquations, reviewHtml } from './review-text.js';

describe('hideEquations', () => {
  const text =
    'Use \\(x^2\\), not \\(\\begin{bmatrix} a \\\\ (b) \\end{bmatrix}\\); \\(x^2\\).';

  it('replaces each equation with a token and puts it back as it was', () => {
    const h = hideEquations(text);
    expect(h.text).toBe('Use ⟦EQ1⟧, not ⟦EQ2⟧; ⟦EQ1⟧.');
    expect(h.restore(h.text)).toBe(text);
    expect(h.restorePlain('See ⟦EQ1⟧ and ⟦EQ9⟧')).toBe('See x^2 and ⟦EQ9⟧');
  });

  it('notices an equation that is gone or made up', () => {
    const h = hideEquations(text);
    expect(h.complete('⟦EQ2⟧ ⟦EQ1⟧')).toBe(true);
    expect(h.complete('⟦EQ1⟧')).toBe(false);
    expect(h.complete('⟦EQ1⟧ ⟦EQ3⟧')).toBe(false);
  });

  it('leaves a review without equations alone', () => {
    const h = hideEquations('A (short) review, f\\(x).');
    expect(h.text).toBe('A (short) review, f\\(x).');
    expect(h.complete('Anything')).toBe(true);
  });
});

describe('reviewHtml (a review in an email)', () => {
  it('makes bold bold, shows the code of an equation and escapes everything', () => {
    expect(reviewHtml('**Major <b>**\n\\(a < b\\) & **see \\(x**2\\)**')).toBe(
      '<b>Major &lt;b&gt;</b><br>a &lt; b &amp; <b>see x**2</b>',
    );
    expect(reviewHtml('x**2 + y**2')).toBe('x**2 + y**2');
  });
});

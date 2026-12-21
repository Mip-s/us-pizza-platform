import { useState } from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { installShortcuts } from './shortcuts.js';

// jsdom has no layout: treat every element as visible and on screen
beforeAll(() => {
  Element.prototype.getClientRects = function () {
    return [{ top: 0, bottom: 10 }];
  };
  Element.prototype.scrollIntoView = function () {};
  installShortcuts();
});
afterEach(cleanup);

function Page() {
  const [q, setQ] = useState('');
  return (
    <div>
      <input type="text" aria-label="note" />
      <input type="search" aria-label="search" value={q} onChange={(e) => setQ(e.target.value)} />
      <p data-testid="q">{q}</p>
    </div>
  );
}

test('Ctrl+F and / jump to the search box', () => {
  render(<Page />);
  const box = screen.getByLabelText('search');
  const ev = fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true });
  expect(ev).toBe(false); // default (browser Find) prevented
  expect(document.activeElement).toBe(box);
  box.blur();
  fireEvent.keyDown(document.body, { key: '/' });
  expect(document.activeElement).toBe(box);
});

test('Ctrl+F inside the search box or another field is left to the browser', () => {
  render(<Page />);
  const box = screen.getByLabelText('search');
  box.focus();
  expect(fireEvent.keyDown(box, { key: 'f', ctrlKey: true })).toBe(true);
  const note = screen.getByLabelText('note');
  note.focus();
  expect(fireEvent.keyDown(note, { key: '/' })).toBe(true);
  expect(document.activeElement).toBe(note);
});

test('Esc clears the search (React state too), then leaves the box', () => {
  render(<Page />);
  const box = screen.getByLabelText('search');
  fireEvent.change(box, { target: { value: 'penang' } });
  expect(screen.getByTestId('q').textContent).toBe('penang');
  box.focus();
  fireEvent.keyDown(box, { key: 'Escape' });
  expect(screen.getByTestId('q').textContent).toBe('');
  expect(document.activeElement).toBe(box);
  fireEvent.keyDown(box, { key: 'Escape' });
  expect(document.activeElement).not.toBe(box);
});

test('back-to-top button is added hidden', () => {
  const btn = document.querySelector('.back-to-top');
  expect(btn).not.toBeNull();
  expect(btn.getAttribute('aria-hidden')).toBe('true');
});

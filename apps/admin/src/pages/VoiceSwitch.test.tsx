// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { adminApi } from '../data.ts';
import { VoiceSwitch } from './VoiceSwitch.tsx';

vi.mock('../data.ts', () => ({ adminApi: vi.fn() }));
afterEach(cleanup);

it('saves with one click, and stays on Free when saving fails', async () => {
  const onChange = vi.fn();
  render(<VoiceSwitch value="free" onChange={onChange} />);
  const paid = screen.getByRole('button', { name: /^Paid/ });

  vi.mocked(adminApi).mockRejectedValueOnce(new Error('No key'));
  fireEvent.click(paid);
  expect((await screen.findByRole('alert')).textContent).toBe('No key');
  expect(onChange).not.toHaveBeenCalled();

  vi.mocked(adminApi).mockResolvedValueOnce({});
  fireEvent.click(paid);
  await screen.findByRole('status');
  expect(adminApi).toHaveBeenLastCalledWith('/admin/settings/voice', { method: 'PUT', body: { voiceMode: 'paid' } });
  expect(onChange).toHaveBeenCalledWith('paid');
});

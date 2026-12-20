import type { ButtonHTMLAttributes } from 'react';

/** The one button style for the admin. Blue = the main action, white = other actions, red = delete or remove. */
export function Button({ variant = 'secondary', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' }) {
  return <button type="button" className={`button button-${variant} ${className}`} {...props} />;
}

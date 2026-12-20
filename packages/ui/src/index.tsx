import { useId, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import * as RadixDialog from '@radix-ui/react-dialog';
import * as RadixSwitch from '@radix-ui/react-switch';
import { Eye, EyeOff, LoaderCircle, Wifi, WifiHigh, WifiLow, WifiZero, X } from 'lucide-react';
import styles from './ui.module.css';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'secondary' | 'primary' | 'ghost' | 'danger';
  iconOnly?: boolean;
};

export function Button({
  variant = 'secondary',
  iconOnly,
  className = '',
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`${styles.button} ${styles[variant]} ${iconOnly ? styles.iconOnly : ''} ${className}`}
      {...props}
    />
  );
}

export function Switch({
  label,
  checked,
  onCheckedChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <RadixSwitch.Root
      className={styles.switch}
      aria-label={label}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
    >
      <span className={styles.track}>
        <RadixSwitch.Thumb className={styles.thumb} />
      </span>
    </RadixSwitch.Root>
  );
}

export function Dialog({
  title,
  description,
  children,
  onClose,
  dismissible = true,
}: {
  title: string;
  description: string;
  children: ReactNode;
  onClose: () => void;
  dismissible?: boolean;
}) {
  const previous = useRef<HTMLElement | null>(null);
  return (
    <RadixDialog.Root
      open
      onOpenChange={(open) => {
        if (!open && dismissible) onClose();
      }}
    >
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={styles.overlay}>
          <RadixDialog.Content
            className={styles.dialog}
            onOpenAutoFocus={(event) => {
              previous.current =
                document.activeElement instanceof HTMLElement ? document.activeElement : null;
              const content = event.currentTarget;
              if (!(content instanceof HTMLElement)) return;
              const preferred = content.querySelector<HTMLElement>('[data-dialog-focus]');
              if (preferred) {
                event.preventDefault();
                preferred.focus();
              }
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (previous.current?.isConnected && !previous.current.hasAttribute('disabled'))
                previous.current.focus();
              else
                Array.from(document.querySelectorAll<HTMLElement>('main h1'))
                  .find((heading) => heading.getClientRects().length > 0)
                  ?.focus();
            }}
            onPointerDownOutside={(event) => event.preventDefault()}
          >
            <div className={styles.dialogHeader}>
              <RadixDialog.Title className={styles.dialogTitle}>{title}</RadixDialog.Title>
              <RadixDialog.Close asChild>
                <Button aria-label="Close dialog" iconOnly variant="ghost" disabled={!dismissible}>
                  <X size={19} aria-hidden="true" />
                </Button>
              </RadixDialog.Close>
            </div>
            <RadixDialog.Description className={styles.dialogDescription}>
              {description}
            </RadixDialog.Description>
            {children}
          </RadixDialog.Content>
        </RadixDialog.Overlay>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

type InputProps = InputHTMLAttributes<HTMLInputElement> & { label: string; suffix?: ReactNode };

export function TextInput({ label, id, suffix, ...props }: InputProps) {
  const generated = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id ?? generated}>{label}</label>
      <div className={styles.inputFrame}>
        <input id={id ?? generated} {...props} />
        {suffix}
      </div>
    </div>
  );
}

export function PasswordInput(props: Omit<InputProps, 'type' | 'suffix'>) {
  const [visible, setVisible] = useState(false);
  return (
    <TextInput
      {...props}
      autoComplete="off"
      autoCapitalize="none"
      spellCheck={false}
      type={visible ? 'text' : 'password'}
      suffix={
        <Button
          variant="ghost"
          iconOnly
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          onClick={() => setVisible((value) => !value)}
        >
          {visible ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}
        </Button>
      }
    />
  );
}

export function SettingsGroup({
  title,
  action,
  children,
}: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={styles.group} aria-labelledby={title ? id : undefined}>
      {title && (
        <div className={styles.groupHeading}>
          <h2 id={id}>{title}</h2>
          {action}
        </div>
      )}
      <div className={styles.panel}>{children}</div>
    </section>
  );
}

export function SettingsRow({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`${styles.row} ${className}`}>{children}</div>;
}

export function SidebarItem({
  icon,
  children,
  current,
  onClick,
}: {
  icon: ReactNode;
  children: ReactNode;
  current?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={styles.sidebarItem}
      type="button"
      aria-current={current ? 'page' : undefined}
      onClick={onClick}
    >
      {icon}
      <span>{children}</span>
    </button>
  );
}

export function LoadingIndicator({ label }: { label?: string }) {
  return (
    <span className={styles.loading} role={label ? 'status' : undefined}>
      <LoaderCircle className={styles.spinner} size={17} aria-hidden="true" />
      {label}
    </span>
  );
}

export function WiFiSignalIcon({
  signal,
  size = 20,
  decorative = false,
}: {
  signal: number;
  size?: number;
  decorative?: boolean;
}) {
  const Icon = signal >= 75 ? Wifi : signal >= 50 ? WifiHigh : signal >= 25 ? WifiLow : WifiZero;
  return (
    <Icon
      size={size}
      aria-hidden={decorative || undefined}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : `Signal strength ${signal}%`}
    />
  );
}

import { ValueTransformer } from 'typeorm';

/** numeric(12,2) comes back from PostgreSQL as a string; the fees module works in numbers. */
export const money: ValueTransformer = {
  to: (value: number | null | undefined) => value,
  from: (value: string | null) => (value === null ? null : Number(value)),
};

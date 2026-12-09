import { z } from 'zod';

export const userRoleSchema = z.enum(['owner', 'manager', 'cashier']);
export type UserRole = z.infer<typeof userRoleSchema>;

const usernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[a-zA-Z0-9._-]+$/, 'Use letters, numbers, dots, underscores or hyphens')
  .transform((value) => value.toLowerCase());

const passwordSchema = z.string().min(12).max(256);
const loginPasswordSchema = z.string().min(1).max(256);
const pinSchema = z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits');
const deviceSchema = z.string().trim().max(100).optional();
const businessIdSchema = z.uuid().optional();
const maxDiscountBpSchema = z.number().int().min(0).max(10_000);

export const loginSchema = z
  .object({
    business_id: businessIdSchema,
    username: usernameSchema,
    password: loginPasswordSchema,
    device: deviceSchema,
  })
  .strict();
export type LoginInput = z.infer<typeof loginSchema>;

export const pinLoginSchema = z
  .object({
    business_id: businessIdSchema,
    username: usernameSchema,
    pin: pinSchema,
    device: deviceSchema,
  })
  .strict();
export type PinLoginInput = z.infer<typeof pinLoginSchema>;

export const createUserSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    username: usernameSchema,
    password: passwordSchema,
    pin: pinSchema.optional(),
    role: userRoleSchema,
    max_discount_bp: maxDiscountBpSchema.default(0),
    active: z.boolean().default(true),
  })
  .strict();
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    username: usernameSchema.optional(),
    password: passwordSchema.optional(),
    pin: pinSchema.nullable().optional(),
    role: userRoleSchema.optional(),
    max_discount_bp: maxDiscountBpSchema.optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

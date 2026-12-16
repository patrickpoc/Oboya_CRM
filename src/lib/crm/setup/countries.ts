import { z } from "zod";

/** Setup -> Countries: the countries of the CRM and who works in which (wire types and input schemas). */

export type SetupCountry = { code: string; name: string; active: boolean; sortOrder: number };

export type SetupCountryUser = {
  id: string;
  fullName: string;
  email: string;
  role: string;
  roleLabel: string;
  status: string;
  /** super_admin works in every country without rows. */
  allCountries: boolean;
  countries: string[];
  defaultCode: string | null;
};

export const countryCreateSchema = z
  .object({
    code: z.string().trim().regex(/^[A-Za-z]{2}$/).transform((v) => v.toUpperCase()),
    name: z.string().trim().min(1).max(80),
  })
  .strict();

export const countryPatchSchema = z
  .object({ name: z.string().trim().min(1).max(80).optional(), active: z.boolean().optional() })
  .strict()
  .refine((v) => v.name !== undefined || v.active !== undefined, { message: "Nothing to update" });

export const userCountriesSchema = z
  .object({
    countries: z.array(z.string().trim().regex(/^[A-Za-z]{2}$/)).max(50),
    defaultCode: z.string().trim().regex(/^[A-Za-z]{2}$/).nullable(),
  })
  .strict();
import { z } from "zod";
import { discoveryHintLimit } from "./flow-history";

export const discoveryCursor = z.object({
  cutoff: z.iso.datetime({ offset: true }),
  key: z.array(z.string().regex(/^-?\d{1,19}$/).refine(value => {
    const n = BigInt(value);
    return n >= -(2n ** 63n) && n < 2n ** 63n;
  })).length(5),
});
export type DiscoveryCursor = z.infer<typeof discoveryCursor>;

export const discoveryHints = z.object({
  viewed: z.array(z.uuid()).max(discoveryHintLimit),
  completed: z.array(z.uuid()).max(discoveryHintLimit),
});

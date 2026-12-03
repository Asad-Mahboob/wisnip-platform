export type NarrationLanguage = "en" | "hi";

export type NarrationVoice = {
  id: string;
  name: string;
  gender: "male" | "female";
  language: NarrationLanguage;
  accent: "American" | "British" | "Indian";
  experimental: boolean;
};

function createVoices(
  prefix: string,
  names: string[],
  gender: NarrationVoice["gender"],
  language: NarrationLanguage,
  accent: NarrationVoice["accent"],
  experimental = false,
): NarrationVoice[] {
  return names.map((name) => ({
    id: `${prefix}_${name.toLowerCase()}`,
    name,
    gender,
    language,
    accent,
    experimental,
  }));
}

export const NARRATION_VOICES: NarrationVoice[] = [
  // American English — female
  ...createVoices(
    "af",
    [
      "Alloy",
      "Aoede",
      "Bella",
      "Heart",
      "Jessica",
      "Kore",
      "Nicole",
      "Nova",
      "River",
      "Sarah",
      "Sky",
    ],
    "female",
    "en",
    "American",
  ),

  // American English — male
  ...createVoices(
    "am",
    [
      "Adam",
      "Echo",
      "Eric",
      "Fenrir",
      "Liam",
      "Michael",
      "Onyx",
      "Puck",
      "Santa",
    ],
    "male",
    "en",
    "American",
  ),

  // British English — female
  ...createVoices(
    "bf",
    ["Alice", "Emma", "Isabella", "Lily"],
    "female",
    "en",
    "British",
  ),

  // British English — male
  ...createVoices(
    "bm",
    ["Daniel", "Fable", "George", "Lewis"],
    "male",
    "en",
    "British",
  ),

  // Hindi — female
  ...createVoices("hf", ["Alpha", "Beta"], "female", "hi", "Indian", true),

  // Hindi — male
  ...createVoices("hm", ["Omega", "Psi"], "male", "hi", "Indian", true),
];

export const DEFAULT_NARRATION_VOICE = "am_onyx";

export const DEFAULT_VOICES: Record<NarrationLanguage, string> = {
  en: "am_onyx",
  hi: "hm_omega",
};

export function getNarrationVoice(id: string): NarrationVoice | undefined {
  return NARRATION_VOICES.find((voice) => voice.id === id);
}

export function isSupportedVoice(id: string): boolean {
  return getNarrationVoice(id) !== undefined;
}

export function getVoicesByLanguage(
  language: NarrationLanguage,
): NarrationVoice[] {
  return NARRATION_VOICES.filter((voice) => voice.language === language);
}

export function isVoiceCompatible(
  id: string,
  language: NarrationLanguage,
): boolean {
  return getNarrationVoice(id)?.language === language;
}

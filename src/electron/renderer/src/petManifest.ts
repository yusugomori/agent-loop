export type PetDefinition = {
  id: string;
  name: string;
  cssClass: string;
  description: string;
  source: "bundled" | "custom" | "imported";
  spritesheetUrl?: string;
  sourcePath?: string;
};

export const bundledPets: PetDefinition[] = [];

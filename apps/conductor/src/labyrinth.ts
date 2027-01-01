import { createLabyrinthClient } from "@infinitum/lbrnth-client";
import type { LabyrinthClientOptions } from "@infinitum/lbrnth-client";
export const createConductorLabyrinth = (options: LabyrinthClientOptions) => createLabyrinthClient("architect", options);

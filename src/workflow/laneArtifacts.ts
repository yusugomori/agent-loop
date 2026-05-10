export function laneArtifactPrefix(laneId: string): string {
  return `lanes/${laneId}`;
}

export function laneArtifactName(laneId: string, name: string): string {
  return `${laneArtifactPrefix(laneId)}/${name}`;
}

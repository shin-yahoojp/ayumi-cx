export interface Size {
  readonly width: number
  readonly height: number
}

export interface ParsedImage extends Size {
  readonly frames: readonly Size[]
  readonly location: boolean
}

export class Metadata {
  location = false
  broken = false

  exif(result: 'gps' | 'clean' | 'broken'): void {
    if (result === 'gps') this.location = true
    if (result === 'broken') this.broken = true
  }

  text(namesGps: boolean): void {
    if (namesGps) this.location = true
  }
}

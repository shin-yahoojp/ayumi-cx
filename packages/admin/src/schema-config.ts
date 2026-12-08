import { config } from 'zod'

// Must run before any schema is constructed: the console's policy reports zod's eval probe as a violation.
config({ jitless: true })

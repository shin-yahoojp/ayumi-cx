import { pathToFileURL } from 'node:url'
import { openEmailSender } from '../drivers/email.js'
import { openStore } from '../drivers/index.js'
import { loadConfig } from '../kernel/config/index.js'
import { systemClock } from '../kernel/ports/clock.js'
import { createLogger, standardOutputSink } from '../kernel/ports/logger.js'
import { systemRandom } from '../kernel/ports/random.js'
import { createModuleDeps } from '../modules/deps.js'
import { deliverEmail } from '../modules/email/delivery.js'
import { loadSecrets } from '../secrets/index.js'

export async function handler(): Promise<void> {
  try {
    const config = loadConfig(process.env)
    if (!config.email || config.email.monthlyLimit === 0) return
    const secrets = await loadSecrets(config)
    const store = await openStore(config, { clock: systemClock })
    try {
      const logger = createLogger({ level: config.logLevel, clock: systemClock, sink: standardOutputSink })
      const deps = createModuleDeps({
        config,
        secrets,
        store,
        logger,
        clock: systemClock,
        random: systemRandom,
        objectStore: null,
        identityIssuer: null,
        webManifest: null,
      })
      if ((await deps.repositories.environment.verify()) !== 'match')
        throw new Error('environment unavailable')
      await deliverEmail(deps, await openEmailSender(config.email, process.env))
    } finally {
      await store.close()
    }
  } catch {
    throw new Error('Email delivery could not complete.')
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await handler().catch(() => {
    process.stderr.write('Email delivery could not complete.\n')
    process.exitCode = 1
  })
}

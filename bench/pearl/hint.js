// Bench only: the sentence of shell-guard without its hook. Is it the plugin or the advice?
import { HINT } from '/opt/plugin/index.js'

export default {
  id: 'bench-hint',
  async setup(ctx) {
    await ctx.session.hook('context', (event) => {
      if (event.tools?.shell) event.system.push({ type: 'text', text: HINT })
    })
  },
}

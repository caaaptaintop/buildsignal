import { commandError, runTick } from './scheduler-tick.js'

runTick(true).catch(commandError)

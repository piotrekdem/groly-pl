// Loads the engine adapters, each of which registers itself with the orchestrator.
// Imported once by the scan endpoint and the admin test endpoint.
import './openaiCompatible';
import './azure';
import './localModel';

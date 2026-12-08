import { Innertube, Log, Platform, type Types } from 'youtubei.js';

const clientPromises = new Map<string, Promise<Innertube>>();
let shimInstalled = false;

function installEvalShim(): void {
  if (shimInstalled) {
    return;
  }
  shimInstalled = true;
  Platform.shim.eval = async (
    data: Types.BuildScriptResult,
    env: Record<string, Types.VMPrimative>,
  ) => {
    const properties: string[] = [];
    if (env.n) {
      properties.push(`n: exportedVars.nFunction(${JSON.stringify(env.n)})`);
    }
    if (env.sig) {
      properties.push(
        `sig: exportedVars.sigFunction(${JSON.stringify(env.sig)})`,
      );
    }
    const code = `${data.output}\nreturn { ${properties.join(', ')} };`;
    const fn = new Function(code) as () => Record<string, unknown>;
    return fn();
  };
}

export function normalizeRegionCode(raw?: string | null): string | undefined {
  if (!raw) {
    return undefined;
  }
  const upper = raw.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(upper) ? upper : undefined;
}

export async function getInnertube(
  cookie?: string,
  region?: string,
): Promise<Innertube> {
  const normalizedRegion = normalizeRegionCode(region);
  const cacheKey = normalizedRegion ?? 'DEFAULT';
  let promise = clientPromises.get(cacheKey);
  if (!promise) {
    Log.setLevel(Log.Level.ERROR);
    installEvalShim();
    promise = Innertube.create({
      cookie,
      retrieve_player: true,
      ...(normalizedRegion ? { location: normalizedRegion } : {}),
    }).catch((err: unknown) => {
      clientPromises.delete(cacheKey);
      throw err;
    });
    clientPromises.set(cacheKey, promise);
  }
  return promise;
}

export function evictInnertube(region?: string): void {
  const normalizedRegion = normalizeRegionCode(region);
  const cacheKey = normalizedRegion ?? 'DEFAULT';
  clientPromises.delete(cacheKey);
}

export async function warmupInnertube(cookie?: string): Promise<void> {
  await getInnertube(cookie);
}

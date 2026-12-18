import type { Builder } from '../kit';
import { build as ahu } from './ahu';
import { build as box } from './box';
import { build as chiller } from './chiller';
import { build as disli } from './disli';
import { build as dizel } from './dizel';
import { build as dtank } from './dtank';
import { build as esanjor } from './esanjor';
import { build as jenset } from './jenset';
import { build as kazan } from './kazan';
import { build as kompresor } from './kompresor';
import { build as konveyor } from './konveyor';
import { build as motor } from './motor';
import { build as nasel } from './nasel';
import { build as palanga } from './palanga';
import { build as pano } from './pano';
import { build as pompa } from './pompa';
import { build as separator } from './separator';
import { build as trafo } from './trafo';
import { build as yangin } from './yangin';
import { build as ytank } from './ytank';

export type Model = (b: Builder) => void;

/** kind -> geometry builder. Keys match registry.KINDS (a test keeps the two in step). */
export const MODELS: ReadonlyMap<string, Model> = new Map([
    ['dizel', dizel], ['jenset', jenset], ['motor', motor], ['disli', disli], ['pompa', pompa], ['yangin', yangin],
    ['kompresor', kompresor], ['separator', separator], ['dtank', dtank], ['ytank', ytank], ['esanjor', esanjor], ['kazan', kazan],
    ['chiller', chiller], ['ahu', ahu], ['pano', pano], ['trafo', trafo], ['nasel', nasel], ['konveyor', konveyor], ['palanga', palanga],
    ['box', box],
]);

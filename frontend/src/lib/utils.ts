/**
 * Utility for merging Tailwind CSS classes
 * Supports both spread arguments and arrays
 */
export function cn(...inputs: (string | undefined | null | false | string[])[]): string {
    const flatInputs = inputs.flat().filter(Boolean);
    return flatInputs
        .join(' ')
        .trim()
        .replace(/\s+/g, ' ');
}

/**
 * Simple variant utility (lightweight alternative to class-variance-authority)
 */
export interface VariantConfig {
    base?: string;
    variants?: Record<string, Record<string, string>>;
    defaultVariants?: Record<string, string>;
}

export function cva(config: VariantConfig) {
    return function (props?: Record<string, string | boolean | undefined>) {
        const classes: string[] = [];

        // Add base classes
        if (config.base) {
            classes.push(config.base);
        }

        // Add variant classes
        if (config.variants && props) {
            for (const [key, value] of Object.entries(props)) {
                if (config.variants[key] && typeof value === 'string') {
                    const variantClass = config.variants[key][value];
                    if (variantClass) {
                        classes.push(variantClass);
                    }
                }
            }
        }

        // Apply defaults for missing props
        if (config.defaultVariants && config.variants) {
            for (const [key, value] of Object.entries(config.defaultVariants)) {
                if (!props?.[key] && config.variants[key]?.[value]) {
                    classes.push(config.variants[key][value]);
                }
            }
        }

        return classes.filter(Boolean).join(' ').trim().replace(/\s+/g, ' ');
    };
}

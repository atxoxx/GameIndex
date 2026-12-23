import * as boolbase from "boolbase";
import {
    type Options as CSSSelectOptions,
    _compileUnsafe as compileToken,
    prepareContext,
} from "css-select";
import { isTraversal, parse, type Selector, SelectorType } from "css-what";
import { type AnyNode, type Document, type Element, isTag } from "domhandler";
import * as DomUtils from "domutils";

import { getDocumentRoot, groupSelectors } from "./helpers.js";
import {
    type CheerioSelector,
    type Filter,
    getLimit,
    isFilter,
} from "./positionals.js";

const adapter = { ...DomUtils, isTag };

const UNIVERSAL_SELECTOR: Selector = {
    type: SelectorType.Universal,
    namespace: null,
};
const SCOPE_PSEUDO: Selector = {
    type: SelectorType.Pseudo,
    name: "scope",
    data: null,
};

/**
 * Options for cheerio-select queries.
 */
export interface Options extends CSSSelectOptions<AnyNode, Element> {
    /** Optional reference to the root of the document. If not set, this will be computed when needed. */
    root?: Document;
}

/**
 * Check whether an element matches a selector.
 * @param element Element to evaluate.
 * @param selector Selector used to match elements.
 * @param options Options that control this operation.
 */
// eslint-disable-next-line unicorn/consistent-boolean-name -- Preserve the existing exported function name.
export function is(
    element: Element,
    selector: string | ((element: Element) => boolean),
    options: Options = {},
): boolean {
    return some([element], selector, options);
}

/**
 * Check whether at least one element in a list matches a selector.
 * @param elements Elements to evaluate.
 * @param selector Selector used to match elements.
 * @param options Options that control this operation.
 */
// eslint-disable-next-line unicorn/consistent-boolean-name -- Preserve the existing exported function name.
export function some(
    elements: Element[],
    selector: string | ((element: Element) => boolean),
    options: Options = {},
): boolean {
    if (typeof selector === "function") return elements.some(selector);

    const [plain, filtered] = groupSelectors(parse(selector));

    return (
        (plain.length > 0 && elements.some(compileToken(plain, options))) ||
        filtered.some(
            (sel) => filterBySelector(sel, elements, options).length > 0,
        )
    );
}

function filterByPosition(
    filter: Filter,
    elements: Element[],
    data: Selector[][] | string | null,
    options: Options,
    partLimit: number,
): Element[] {
    const position =
        // eslint-disable-next-line unicorn/prefer-number-coercion -- Preserve integer-prefix parsing of selector arguments.
        typeof data === "string" ? Number.parseInt(data, 10) : Number.NaN;

    switch (filter) {
        case "first": {
            // Already done in `getLimit`
            return elements;
        }
        case "lt": {
            // Already done in `getLimit`, except for negative indices
            if (position < 0) {
                const end = Math.min(elements.length + position, partLimit);
                return end > 0 ? elements.slice(0, end) : [];
            }
            return elements;
        }
        case "last": {
            return elements.length > 0
                ? [elements[elements.length - 1]]
                : elements;
        }
        case "nth":
        case "eq": {
            const index = position < 0 ? elements.length + position : position;
            /*
             * As in jQuery, only an exact integer reaches the first element from
             * the end. Other indices keep their integer-prefix reading, so
             * `:eq(-1.5)` is still `:eq(-1)`.
             */
            return index >= 0 &&
                index < elements.length &&
                (position !== -elements.length || Number(data) === position)
                ? // eslint-disable-next-line unicorn/no-unsafe-property-key -- The index is in bounds.
                  [elements[index]]
                : [];
        }
        case "gt": {
            // `:gt(-1)` starts past the last element.
            return Number.isFinite(position) && position !== -1
                ? elements.slice(position + 1)
                : [];
        }
        case "even": {
            return elements.filter((_, index) => index % 2 === 0);
        }
        case "odd": {
            return elements.filter((_, index) => index % 2 === 1);
        }
        case "not": {
            // An enclosing traversal's root func does not apply to the arguments.
            const filtered = new Set(
                filterParsed(data as Selector[][], elements, {
                    ...options,
                    rootFunc: boolbase.trueFunc,
                }),
            );

            return elements.filter((element) => !filtered.has(element));
        }
    }
}

/**
 * Filter a list of nodes by selector.
 * @param selector Selector used to match elements.
 * @param elements Elements to evaluate.
 * @param options Options that control this operation.
 */
export function filter(
    selector: string,
    elements: AnyNode[],
    options: Options = {},
): Element[] {
    return filterParsed(parse(selector), elements, options);
}

/**
 * Filter a set of elements by a selector.
 *
 * Will return elements in the original order.
 * @param selector Selector to filter by.
 * @param elements Elements to filter.
 * @param options Options for selector.
 */
function filterParsed(
    selector: Selector[][],
    elements: AnyNode[],
    options: Options,
): Element[] {
    if (elements.length === 0) return [];

    const [plainSelectors, filteredSelectors] = groupSelectors(selector);
    let found: undefined | Set<Element>;

    if (plainSelectors.length > 0) {
        const filtered = filterElements(elements, plainSelectors, options);

        // If there are no filters, just return
        if (filteredSelectors.length === 0) {
            return filtered;
        }

        // Otherwise, we have to do some filtering
        if (filtered.length > 0) {
            found = new Set(filtered);
        }
    }

    for (let index = 0; index < filteredSelectors.length; index++) {
        if (found && found.size === 0) break;

        const filteredSelector = filteredSelectors[index];
        let missing = elements;
        if (found) {
            const foundElements = found;
            missing = elements.filter(
                (element) => isTag(element) && !foundElements.has(element),
            );
        }

        if (missing.length === 0) break;
        const filtered = filterBySelector(filteredSelector, elements, options);

        if (filtered.length > 0) {
            if (found) {
                for (const element of filtered) {
                    found.add(element);
                }
            } else {
                /*
                 * If we haven't found anything before the last selector,
                 * just return what we found now.
                 */
                if (index === filteredSelectors.length - 1) {
                    return filtered;
                }

                found = new Set(filtered);
            }
        }
    }

    return found === undefined
        ? []
        : ((found.size === elements.length
              ? elements
              : // Filter elements to preserve order
                elements.filter((element) =>
                    (found as Set<AnyNode>).has(element),
                )) as Element[]);
}

function filterBySelector(
    selector: Selector[],
    elements: AnyNode[],
    options: Options,
) {
    if (selector.some(isTraversal)) {
        /*
         * Get root node, run selector with the scope
         * set to all of our nodes.
         */
        // An empty list has no document; searching it runs the selector as usual.
        const root =
            options.root ??
            (elements.length > 0 ? getDocumentRoot(elements[0]) : elements);
        const internalOptions = {
            ...options,
            context: elements,
            relativeSelector: false,
        };
        selector.push(SCOPE_PSEUDO);
        return findFilterElements(
            root,
            selector,
            internalOptions,
            true,
            elements.length,
        );
    }
    // Performance optimization: If we don't have to traverse, just filter set.
    return findFilterElements(
        elements,
        selector,
        options,
        false,
        elements.length,
    );
}

/**
 * Select matching elements from a root node or list of nodes.
 * @param selector Selector used to match elements.
 * @param root Root node or node list to search from.
 * @param options Options that control this operation.
 * @param limit Maximum number of results to return.
 */
export function select(
    selector: string | ((element: Element) => boolean),
    root: AnyNode | AnyNode[],
    options: Options = {},
    limit = Number.POSITIVE_INFINITY,
): Element[] {
    if (typeof selector === "function") {
        return find(root, selector);
    }

    const [plain, filtered] = groupSelectors(parse(selector));

    const results: Element[][] = filtered.map((sel) =>
        findFilterElements(root, sel, options, true, limit),
    );

    // Plain selectors can be queried in a single go
    if (plain.length > 0) {
        results.push(findElements(root, plain, options, limit));
    }

    if (results.length === 0) {
        return [];
    }

    // If there was only a single selector, just return the result
    if (results.length === 1) {
        return results[0];
    }

    // Sort results, filtering for duplicates
    return DomUtils.uniqueSort(results.flat());
}

/**
 *
 * @param root Element(s) to search from.
 * @param selector Selector to look for.
 * @param options Options for querying.
 * @param shouldQueryForSelector Query multiple levels deep for the initial selector, even if it doesn't contain a traversal.
 * @param totalLimit Overall cap on the number of collected results.
 */
function findFilterElements(
    root: AnyNode | AnyNode[],
    selector: Selector[],
    options: Options,
    shouldQueryForSelector: boolean,
    totalLimit: number,
): Element[] {
    const filterIndex = selector.findIndex((token) => isFilter(token));
    const sub = selector.slice(0, filterIndex);
    const filter = selector[filterIndex] as CheerioSelector;
    // If we are at the end of the selector, we can limit the number of elements to retrieve.
    const partLimit =
        selector.length - 1 === filterIndex
            ? totalLimit
            : Number.POSITIVE_INFINITY;

    /*
     * Set the number of elements to retrieve.
     * Eg. for :first, we only have to get a single element.
     */
    const limit = getLimit(filter.name, filter.data, partLimit);

    if (limit === 0) return [];

    /*
     * Skip `findElements` call if our selector starts with a positional
     * pseudo.
     */
    const elementsNoLimit =
        sub.length === 0 && !Array.isArray(root)
            ? DomUtils.getChildren(root).filter(isTag)
            : sub.length === 0
              ? (Array.isArray(root) ? root : [root]).filter(isTag)
              : shouldQueryForSelector || sub.some(isTraversal)
                ? findElements(root, [sub], options, limit)
                : filterElements(root, [sub], options);

    const elements = elementsNoLimit.slice(0, limit);

    let result = filterByPosition(
        filter.name,
        elements,
        filter.data,
        options,
        partLimit,
    );

    if (result.length === 0 || selector.length === filterIndex + 1) {
        return result;
    }

    const remainingSelector = selector.slice(filterIndex + 1);
    const hasRemainingTraversal = remainingSelector.some(isTraversal);

    if (hasRemainingTraversal) {
        if (isTraversal(remainingSelector[0])) {
            const { type } = remainingSelector[0];

            if (
                type === SelectorType.Sibling ||
                type === SelectorType.Adjacent
            ) {
                // If we have a sibling traversal, we need to also look at the siblings.
                result = DomUtils.removeSubsets(
                    appendNextSiblings(result),
                ) as Element[];
            }

            // Avoid a traversal-first selector error.
            remainingSelector.unshift(UNIVERSAL_SELECTOR);
        }

        options = {
            ...options,
            // Avoid absolutizing the selector
            relativeSelector: false,
            /*
             * Add a custom root func, to make sure traversals don't match elements
             * that aren't a part of the considered tree.
             */
            rootFunc: (element: Element) => result.includes(element),
        };
    } else if (options.rootFunc && options.rootFunc !== boolbase.trueFunc) {
        options = { ...options, rootFunc: boolbase.trueFunc };
    }

    /*
     * If we have another filter, recursively call `findFilterElements`,
     * with the `recursive` flag disabled. We only have to look for more
     * elements when we see a traversal.
     *
     * Otherwise,
     */
    return remainingSelector.some((token) => isFilter(token))
        ? findFilterElements(
              result,
              remainingSelector,
              options,
              false,
              totalLimit,
          )
        : hasRemainingTraversal
          ? // Query existing elements to resolve traversal.
            findElements(result, [remainingSelector], options, totalLimit)
          : // If we don't have any more traversals, simply filter elements.
            filterElements(result, [remainingSelector], options);
}

interface CompiledQuery {
    (element: Element): boolean;
    shouldTestNextSiblings?: boolean;
}

function findElements(
    root: AnyNode | AnyNode[],
    sel: Selector[][],
    options: Options,
    limit: number,
): Element[] {
    const isMatch: CompiledQuery = compileToken<AnyNode, Element>(
        sel,
        options,
        root,
    );

    return find(root, isMatch, limit);
}

function find(
    root: AnyNode | AnyNode[],
    isMatch: CompiledQuery,
    limit = Number.POSITIVE_INFINITY,
): Element[] {
    const elements = prepareContext<AnyNode, Element>(
        isMatch.shouldTestNextSiblings ? appendNextSiblings(root) : root,
        adapter,
    );

    return DomUtils.find(
        (node: AnyNode) => isTag(node) && isMatch(node),
        elements,
        true,
        limit,
    ) as Element[];
}

/**
 * Get the passed nodes, followed by their next siblings, visiting each
 * sibling once.
 * @param root Node(s) to add the next siblings of.
 */
function appendNextSiblings(root: AnyNode | AnyNode[]): AnyNode[] {
    const nodes = Array.isArray(root) ? root : [root];
    const result = [...nodes];
    const seen = nodes.length > 1 ? new Set<AnyNode>() : undefined;

    for (const node of nodes) {
        // Stop at a node whose next siblings were already added.
        for (
            let sibling: AnyNode | null = node;
            sibling && !seen?.has(sibling);
            sibling = sibling.next
        ) {
            seen?.add(sibling);
            if (sibling !== node && isTag(sibling)) {
                result.push(sibling);
            }
        }
    }

    return result;
}

function filterElements(
    elements: AnyNode | AnyNode[],
    sel: Selector[][],
    options: Options,
): Element[] {
    const els = (Array.isArray(elements) ? elements : [elements]).filter(isTag);

    if (els.length === 0) return els;

    const query = compileToken<AnyNode, Element>(sel, options);
    return query === boolbase.trueFunc ? els : els.filter(query);
}

"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getDocumentRoot = getDocumentRoot;
exports.groupSelectors = groupSelectors;
const positionals_js_1 = require("./positionals.js");
/**
 * Get the document root node for a given node.
 * @param node Node to inspect.
 */
function getDocumentRoot(node) {
    while (node.parent)
        node = node.parent;
    return node;
}
/**
 * Split selectors into plain selectors and selectors using positional filters.
 * @param selectors Selector groups to split into plain and positional selectors.
 */
function groupSelectors(selectors) {
    const filteredSelectors = [];
    const plainSelectors = [];
    for (const selector of selectors) {
        if (selector.some((token) => (0, positionals_js_1.isFilter)(token))) {
            filteredSelectors.push(selector);
        }
        else {
            plainSelectors.push(selector);
        }
    }
    return [plainSelectors, filteredSelectors];
}

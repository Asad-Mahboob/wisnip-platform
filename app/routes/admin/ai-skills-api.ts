// JSON endpoint for the Agent Skills page. A fetch POST to the page route itself is a document
// request and answers with HTML, which broke export ("atob … not correctly encoded"), diffs and evaluations.
export { action } from "./ai-skills";

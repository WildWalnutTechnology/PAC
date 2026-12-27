import { createFileRoute } from "@tanstack/react-router";

import { IssuesPage } from "../components/issue/IssuesPage";
import { issuesSearchFromUrl } from "../components/issue/issuesSearch.logic";
import { scopeListSearch } from "../pac/workspace/pagePanels"; // PAC: keep list history on its computer.

export const Route = createFileRoute("/_chat/issues")({
  validateSearch: issuesSearchFromUrl,
  search: { middlewares: [scopeListSearch] },
  component: IssuesPage,
});

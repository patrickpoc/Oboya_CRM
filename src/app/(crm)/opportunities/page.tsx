import { redirect } from "next/navigation";
import OpportunitiesListPage, { generateMetadata as listMetadata } from "./list/page";

export const generateMetadata = listMetadata;

/**
 * Opportunities open on the board (the screen sellers work in); the table lives at /opportunities/list.
 * Links that carry filters or a search (related lists, "see all" in the search) still get the table.
 */
export default async function OpportunitiesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  if (Object.keys(params).length === 0) redirect("/opportunities/pipeline");
  return OpportunitiesListPage({ searchParams: Promise.resolve(params) });
}
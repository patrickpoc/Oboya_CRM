"use client";

import { createContext, useContext } from "react";

/** The country new records go to (the one on screen, or the default one while looking at all countries). */
const CrmCountryContext = createContext<string | null>(null);

export const CrmCountryProvider = CrmCountryContext.Provider;
export const useWorkingCountry = () => useContext(CrmCountryContext);
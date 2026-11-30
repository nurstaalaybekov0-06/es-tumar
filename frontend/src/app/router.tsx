import { createBrowserRouter } from "react-router";

import { NotFound } from "./NotFound";
import { RootLayout } from "./RootLayout";
import { Home } from "./Home";

export const router = createBrowserRouter([
  {
    element: <RootLayout />,
    children: [
      { path: "/", element: <Home /> },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

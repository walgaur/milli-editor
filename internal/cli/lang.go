package cli

import (
	"fmt"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	"milli/internal/toolchain"
)

func (a *app) langCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "lang",
		Short: "Show which compilers and interpreters milli found",
	}
	cmd.AddCommand(a.langListCmd())
	return cmd
}

func (a *app) langListCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "list",
		Short: "Show every language with the program it uses and its version",
		Long: "Show every language with the compiler or interpreter milli uses and its version.\n" +
			"Milli finds the usual program (g++, python3, node, java…) on your PATH; to use another\n" +
			"one, set its path in the editor: Settings → Languages.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			paths := map[string]string{}
			if store, err := a.store(); err == nil {
				if st, err := store.Settings(); err == nil {
					for id, ls := range st.Languages {
						paths[id] = ls.Path
					}
				}
			}
			catalog := toolchain.NewCatalog(a.langs, toolchain.NewDetector(time.Minute), func() map[string]string { return paths })
			tw := tabwriter.NewWriter(cmd.OutOrStdout(), 0, 4, 2, ' ', 0)
			fmt.Fprintln(tw, "ID\tNAME\tPROGRAM\tSTATUS\tVERSION")
			for _, l := range catalog.List(cmd.Context()) {
				status, version := "not found", "-"
				if l.Available {
					status, version = "ok", l.Version
				}
				fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", l.ID, l.Name, l.Program, status, version)
			}
			return tw.Flush()
		},
	}
}

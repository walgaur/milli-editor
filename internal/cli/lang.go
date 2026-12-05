package cli

import (
	"fmt"
	"text/tabwriter"
	"time"

	"github.com/spf13/cobra"

	"milli/internal/api"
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
		Short: "Show every compiler and interpreter milli found, and which one runs",
		Long: "Show every compiler and interpreter milli found for each language; * marks the one\n" +
			"Run uses (the newest, or the one picked in the editor's top bar). Milli looks on your\n" +
			"PATH and in the usual install folders (pyenv, nvm, SDKMAN, /usr/lib/jvm, …); add others\n" +
			"in the editor: Settings → Languages.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			var langs map[string]api.LanguageSettings
			if store, err := a.store(); err == nil {
				if st, err := store.Settings(); err == nil {
					langs = st.Languages
				}
			}
			catalog := toolchain.NewCatalog(a.langs, toolchain.NewDetector(time.Minute), func() map[string]api.LanguageSettings { return langs })
			tw := tabwriter.NewWriter(cmd.OutOrStdout(), 0, 4, 2, ' ', 0)
			fmt.Fprintln(tw, "LANGUAGE\tVERSION\tPROGRAM")
			for _, l := range catalog.List(cmd.Context()) {
				if len(l.Versions) == 0 {
					fmt.Fprintf(tw, "%s\t  not found\t%s\n", l.Name, l.DefaultProgram)
				}
				for i, v := range l.Versions {
					name, mark, note := "", " ", ""
					if i == 0 {
						name = l.Name
					}
					if v.ID == l.Selected {
						mark = "*"
					}
					if v.Added {
						note = "  (added)"
					}
					fmt.Fprintf(tw, "%s\t%s %s\t%s%s\n", name, mark, v.Label, v.Program, note)
				}
				for _, p := range l.AddedPaths {
					if p.Problem != "" {
						fmt.Fprintf(tw, "\t  ✗ not used\t%s: %s\n", p.Path, p.Problem)
					}
				}
				for _, f := range l.Skipped {
					fmt.Fprintf(tw, "\t  skipped\t%s (hides %d)\n", f.Path, f.Hidden)
				}
			}
			return tw.Flush()
		},
	}
}

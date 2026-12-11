package cli

import (
	"fmt"
	"net"
	"strconv"

	"milli/internal/address"
	"milli/internal/instance"
	"milli/internal/settings"
)

// guideRemote is the guide's section on using Milli from other machines.
const guideRemote = "https://github.com/walgaur/milli-editor/blob/mainline/docs/guide.md#remote-access"

// printStartup prints the link(s) to open, and a warning when Milli can be reached from
// other machines without HTTPS. In public mode the links carry no token: opening them
// asks for the password.
func printStartup(at instance.Address, token string) {
	links := at.Links(token)
	fmt.Printf("milli running at %s\n", links[0])
	for _, l := range links[1:] {
		fmt.Printf("             or %s\n", l)
	}
	if at.PublicMode {
		fmt.Println("Public mode: opening it asks for the password. For HTTPS, put a reverse proxy")
		fmt.Println("(Caddy or nginx) in front: " + guideRemote)
		if !address.IsLocal(at.Host) {
			fmt.Printf("Milli also listens beyond this machine: keep port %d closed in the firewall.\n", at.Port)
		}
		return
	}
	if address.IsLocal(at.Host) && at.Public == nil {
		return
	}
	defer fmt.Println("Milli can be reached from other machines. For access from the internet, use public mode:\n" +
		"`milli config set mode public`.")
	if ip := net.ParseIP(at.Host); ip != nil && ip.IsUnspecified() && at.Public == nil {
		fmt.Println("On a cloud server, use its public IP or domain in place of these addresses,")
		fmt.Printf("and allow port %d in its firewall.\n", at.Port)
	}
	if at.Public == nil || at.Public.Scheme != "https" || !address.IsLocal(at.Host) {
		fmt.Println()
		fmt.Println("Warning: milli can be reached from other machines over plain HTTP.")
		fmt.Println("Anyone with the link can run code as you, and the link can be read on the network.")
		fmt.Println("For anything beyond a quick test, put it behind HTTPS:")
		fmt.Println(guideRemote)
	}
}

// alreadyRunning explains that this user's milli is running and how to reach or stop it.
func alreadyRunning(r *instance.RunningError, token string) error {
	where := "Run `milli url` for its link."
	if r.Info.Port != 0 {
		public, _ := address.ParsePublicURL(r.Info.PublicURL)
		at := instance.Address{Host: r.Info.Host, Port: r.Info.Port, Public: public, PublicMode: r.Info.Mode == settings.ModePublic}
		where = "Its link: " + at.Links(token)[0]
	}
	//lint:ignore ST1005 printed to the terminal as a whole message
	return fmt.Errorf("%w\n%s\nTo start a new one, stop it first: Ctrl+C in its terminal, or `milli service stop`.",
		r, where)
}

// portInUse explains that another program has the port and how to choose another one.
func portInUse(host string, port int) error {
	other := "<port>"
	if p := address.FreePort(host, port); p != 0 {
		other = strconv.Itoa(p)
	}
	return fmt.Errorf("port %d is already in use by another program.\n"+
		"Start milli on another port:  milli serve --port %s\n"+
		"To always use that port:      milli config set port %s",
		port, other, other)
}

// notLocalAddress explains a --host that isn't an address of this machine.
func notLocalAddress(host string) error {
	return fmt.Errorf("can't listen on %s: it isn't an address of this machine.\n"+
		"To accept connections on every address (e.g. a cloud server's public IP), use --host 0.0.0.0", host)
}
